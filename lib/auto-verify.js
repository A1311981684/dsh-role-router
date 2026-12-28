/*
 * Automatic verification gate for dsh-role-router: when a turn mutates workspace
 * files under a non-review model, runs an independent check with the configured
 * `review` model using real diffs and command outcomes before allowing the turn
 * to finish.
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const DEFAULT_AUTO_VERIFY_MAX_RETRIES = 2
export const MAX_AUTO_VERIFY_RETRIES = 5

const MAX_TRACKED_SESSIONS = 200
const MAX_PENDING_CALLS = 128
const MAX_EDITED_FILES = 24
const MAX_COMMAND_RUNS = 8
const MAX_GIT_DIFF_BYTES = 200 * 1024
const MAX_GIT_DIFF_CHARS = 48000
const MAX_UNTRACKED_FILE_CHARS = 6000
const MAX_ASSISTANT_SUMMARY_CHARS = 4000
const MAX_USER_PROMPT_CHARS = 4000
const MAX_COMMAND_OUTPUT_CHARS = 1200
const GIT_TIMEOUT_MS = 6000
const WRITE_TOOLS = new Set(['edit', 'write', 'apply_patch'])
const COMMAND_TOOLS = new Set(['bash', 'pwsh'])

const AUTO_VERIFY_SYSTEM = `你是独立验收者。请对照「用户原始需求」和「本回合真实变更与命令结果」，核实代码或文件改动是否正确、完整、没有明显遗漏或敷衍（例如空实现、未按要求修改、测试失败却声称通过、引入明显语法/逻辑错误或无关破坏）。
只根据提供的真实材料判断，不要假设自己能运行额外命令。
只输出一个 JSON 对象：{"verdict":"PASS"|"FAIL","summary":"不超过40字的一句话结论","issues":["具体问题（含文件或位置与修复要求）"]}。
规则：
- 没有阻断性问题时输出 verdict="PASS"，issues=[]。
- 只有确实存在未满足需求、逻辑/边界缺陷、或验证失败时才输出 verdict="FAIL"，issues 最多 6 条，每条简明可执行，不要吹毛求疵。`

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

export function normalizeAutoVerify(value) {
  if (!isObject(value)) {
    return {
      enabled: false,
      maxRetries: DEFAULT_AUTO_VERIFY_MAX_RETRIES,
    }
  }
  const enabled = typeof value.enabled === 'boolean' ? value.enabled : false
  const maxRetries = Number.isSafeInteger(value.maxRetries)
    && value.maxRetries >= 1
    && value.maxRetries <= MAX_AUTO_VERIFY_RETRIES
    ? value.maxRetries
    : DEFAULT_AUTO_VERIFY_MAX_RETRIES
  return { enabled, maxRetries }
}

export function validateAutoVerifyInput(value) {
  if (!isObject(value)) throw new Error('autoVerify 必须是对象')
  for (const key of Object.keys(value)) {
    if (key !== 'enabled' && key !== 'maxRetries') {
      throw new Error(`autoVerify 不支持「${key}」`)
    }
  }
  if (typeof value.enabled !== 'boolean') {
    throw new Error('autoVerify.enabled 必须是布尔值')
  }
  let maxRetries = DEFAULT_AUTO_VERIFY_MAX_RETRIES
  if (Object.hasOwn(value, 'maxRetries') && value.maxRetries !== undefined && value.maxRetries !== null) {
    if (
      !Number.isSafeInteger(value.maxRetries)
      || value.maxRetries < 1
      || value.maxRetries > MAX_AUTO_VERIFY_RETRIES
    ) {
      throw new Error(`autoVerify.maxRetries 必须是 1~${MAX_AUTO_VERIFY_RETRIES} 的整数`)
    }
    maxRetries = value.maxRetries
  }
  return {
    enabled: value.enabled,
    maxRetries,
  }
}

function textFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text !== '') {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

function safeJsonParse(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function tailText(text, maxChars) {
  if (typeof text !== 'string') return ''
  if (text.length <= maxChars) return text
  return `…\n${text.slice(-maxChars)}`
}

function headText(text, maxChars) {
  if (typeof text !== 'string') return ''
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n…(已截断)`
}

function sanitizeJsonMatch(raw) {
  if (typeof raw !== 'string') return ''
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1] : raw
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) return ''
  return candidate.slice(start, end + 1)
}

export function parseVerifyDecision(raw) {
  const jsonText = sanitizeJsonMatch(raw)
  if (jsonText === '') return null
  let parsed
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return null
  }
  if (!isObject(parsed) || typeof parsed.verdict !== 'string') return null
  const verdict = parsed.verdict.trim().toUpperCase()
  if (verdict !== 'PASS' && verdict !== 'FAIL') return null
  const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : ''
  const issues = Array.isArray(parsed.issues)
    ? parsed.issues
      .filter((item) => typeof item === 'string' && item.trim() !== '')
      .map((item) => item.trim())
      .slice(0, 6)
    : []
  if (verdict === 'FAIL' && issues.length === 0) {
    issues.push(summary !== '' ? summary : '核实未通过，请复查本回合改动。')
  }
  return {
    verdict,
    summary,
    issues: verdict === 'PASS' ? [] : issues,
  }
}

async function defaultRunGit(cwd, args) {
  if (!nonEmptyString(cwd)) return null
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_GIT_DIFF_BYTES,
      encoding: 'utf8',
    })
    return stdout
  } catch {
    return null
  }
}

function resolveSessionCwd(ctx, agent) {
  try {
    const wd = typeof ctx?.get === 'function' ? ctx.get('workingDirectory') : undefined
    const sessionCwd = wd && typeof wd.get === 'function' ? wd.get(agent?.session) : undefined
    if (nonEmptyString(sessionCwd)) return sessionCwd.trim()
  } catch {
    // Fall back to session header cwd when workingDirectory service is unavailable.
  }
  const headerCwd = agent?.session?.header?.cwd
  return nonEmptyString(headerCwd) ? headerCwd.trim() : ''
}

function recordEditedMeta(editedFiles, toolName, args, meta) {
  if (editedFiles.size >= MAX_EDITED_FILES) return
  if (Array.isArray(meta?.diffs)) {
    for (const diff of meta.diffs) {
      if (!isObject(diff) || !nonEmptyString(diff.path)) continue
      const path = diff.path.trim()
      const existing = editedFiles.get(path) ?? { path, toolName, snippets: [] }
      if (typeof diff.oldText === 'string' || typeof diff.newText === 'string') {
        const snippet = [
          diff.oldText === null || diff.oldText === undefined ? '' : `--- before\n${headText(diff.oldText, 1500)}`,
          typeof diff.newText === 'string' ? `+++ after\n${headText(diff.newText, 2000)}` : '',
        ].filter(Boolean).join('\n')
        if (snippet !== '' && existing.snippets.length < 4) existing.snippets.push(snippet)
      }
      editedFiles.set(path, existing)
    }
    return
  }
  const candidatePath = nonEmptyString(meta?.path)
    ? meta.path.trim()
    : (nonEmptyString(args?.file_path) ? args.file_path.trim() : '')
  if (candidatePath !== '' && !editedFiles.has(candidatePath)) {
    editedFiles.set(candidatePath, { path: candidatePath, toolName, snippets: [] })
  }
}

function parseUntrackedPaths(statusText) {
  if (typeof statusText !== 'string' || statusText === '') return []
  const paths = []
  for (const line of statusText.split('\n')) {
    if (!line.startsWith('?? ')) continue
    const rel = line.slice(3).trim()
    if (rel !== '' && !rel.endsWith('/')) paths.push(rel)
  }
  return paths
}

async function readSafeExcerpt(cwd, targetPath, maxChars) {
  const fullPath = isAbsolute(targetPath)
    ? targetPath
    : (nonEmptyString(cwd) ? resolve(cwd, targetPath) : '')
  if (fullPath === '') return ''
  try {
    const content = await readFile(fullPath, 'utf8')
    return headText(content, maxChars)
  } catch {
    return ''
  }
}

export function buildVerifyMaterial({
  userPrompt,
  gitStatus,
  gitDiff,
  editedFiles,
  untrackedExcerpts,
  commandRuns,
  lastAssistantText,
}) {
  const sections = []
  sections.push(`## 用户原始需求\n${nonEmptyString(userPrompt) ? userPrompt.trim() : '（未捕获到用户文本，请以变更和命令输出为准）'}`)

  if (nonEmptyString(gitStatus)) {
    sections.push(`## Git 工作区状态\n\`\`\`\n${headText(gitStatus.trim(), 4000)}\n\`\`\``)
  }

  if (nonEmptyString(gitDiff)) {
    sections.push(`## Git 实际 Diff\n\`\`\`diff\n${headText(gitDiff.trim(), MAX_GIT_DIFF_CHARS)}\n\`\`\``)
  } else if (editedFiles.length > 0) {
    const fileLines = editedFiles.map((entry) => {
      const head = `### ${entry.path}（工具：${entry.toolName}）`
      return entry.snippets.length > 0 ? `${head}\n${entry.snippets.join('\n')}` : head
    })
    sections.push(`## 工具记录的变更\n${headText(fileLines.join('\n\n'), MAX_GIT_DIFF_CHARS)}`)
  }

  if (Array.isArray(untrackedExcerpts) && untrackedExcerpts.length > 0) {
    const blocks = untrackedExcerpts.map(
      ({ path, content }) => `### 新建文件：${path}\n\`\`\`\n${content}\n\`\`\``,
    )
    sections.push(`## 新增文件预览\n${blocks.join('\n\n')}`)
  }

  if (Array.isArray(commandRuns) && commandRuns.length > 0) {
    const lines = commandRuns.map((run, index) => {
      const header = `${index + 1}. \`${run.command}\` (${run.isError ? '失败' : '完成'})`
      return run.output === '' ? header : `${header}\n\`\`\`\n${run.output}\n\`\`\``
    })
    sections.push(`## 本回合命令与测试输出\n${lines.join('\n')}`)
  }

  if (nonEmptyString(lastAssistantText)) {
    sections.push(`## 工作模型最后一轮答复（仅供参考，以代码和命令为准）\n${headText(lastAssistantText.trim(), MAX_ASSISTANT_SUMMARY_CHARS)}`)
  }

  return sections.join('\n\n')
}

export function formatSteerMessage(decision, attempt, maxRetries) {
  const lines = [
    `自动核实未通过（第 ${attempt}/${maxRetries} 次复核，由独立审查模型给出）：`,
    ...(decision.summary !== '' ? [`结论：${decision.summary}`] : []),
    '',
    '请逐条修复以下问题（只解决这些问题，不要顺手改动无关代码；修完后重新跑相关验证命令再汇报）：',
    ...decision.issues.map((issue, index) => `${index + 1}. ${issue}`),
  ]
  return lines.join('\n')
}

export function formatExhaustedNotice(decision, maxRetries) {
  const lines = [
    `自动核实仍未通过（已达返工上限 ${maxRetries} 次，停止继续打回）。以下问题请人工确认：`,
    ...(decision.summary !== '' ? [`结论：${decision.summary}`] : []),
    ...decision.issues.map((issue, index) => `${index + 1}. ${issue}`),
  ]
  return lines.join('\n')
}

export function createTurnVerifyTracker({ runGit = defaultRunGit } = {}) {
  const turns = new Map()
  const pendingCalls = new Map()

  const ensureTurn = (session, turnNumber) => {
    const sessionId = String(session.id)
    const existing = turns.get(sessionId)
    if (existing !== undefined && existing.turn === turnNumber) return existing
    const cwd = nonEmptyString(session?.header?.cwd) ? session.header.cwd.trim() : ''
    const state = {
      turn: turnNumber,
      cwd,
      userPrompt: '',
      baselineGitStatus: null,
      baselinePromise: cwd !== ''
        ? runGit(cwd, ['status', '--porcelain']).catch(() => null)
        : Promise.resolve(null),
      hadFileMutation: false,
      hadCommandTool: false,
      editedFiles: new Map(),
      commandRuns: [],
      lastAssistantText: '',
      usedFinalRole: false,
      retryCount: 0,
    }
    state.baselinePromise.then((status) => {
      state.baselineGitStatus = status
    })
    turns.set(sessionId, state)
    while (turns.size > MAX_TRACKED_SESSIONS) {
      const oldest = turns.keys().next().value
      turns.delete(oldest)
    }
    return state
  }

  const observeSessionEvent = (session, event) => {
    if (!session || session.id === undefined || session.id === null) return
    if ((session.header?.delegationDepth ?? 0) !== 0 || session.header?.origin === 'subagent') {
      return
    }
    const sessionId = String(session.id)
    const type = event?.type
    if (type === 'turn/start') {
      ensureTurn(session, event.data?.turn)
      return
    }
    if (type === 'turn/end') {
      turns.delete(sessionId)
      return
    }
    const state = turns.get(sessionId)
    if (state === undefined) return

    if (type === 'user/message') {
      if (event.data?.source?.kind !== 'user') return
      const text = textFromBlocks(event.data.content)
      if (text.trim() === '') return
      state.userPrompt = headText(
        state.userPrompt === '' ? text : `${state.userPrompt}\n${text}`,
        MAX_USER_PROMPT_CHARS,
      )
      return
    }

    if (type === 'tool/call') {
      const callId = event.data?.callId
      if (callId !== undefined && callId !== null) {
        pendingCalls.set(String(callId), {
          sessionId,
          name: event.data?.name ?? '',
          args: safeJsonParse(event.data?.arguments),
        })
        while (pendingCalls.size > MAX_PENDING_CALLS) {
          const oldest = pendingCalls.keys().next().value
          pendingCalls.delete(oldest)
        }
      }
      return
    }

    if (type === 'tool/result') {
      const msg = event.data?.message
      const callId = msg?.callId
      const call = callId === undefined || callId === null ? undefined : pendingCalls.get(String(callId))
      if (callId !== undefined && callId !== null) pendingCalls.delete(String(callId))
      const toolName = call?.name || msg?.name || ''
      const isError = Boolean(msg?.isError)
      const outputText = textFromBlocks(msg?.content)

      if (toolName === 'switch_role' && !isError) {
        state.usedFinalRole = true
        return
      }
      if (WRITE_TOOLS.has(toolName) && !isError) {
        state.hadFileMutation = true
        recordEditedMeta(state.editedFiles, toolName, call?.args, event.data?.meta)
        return
      }
      if (COMMAND_TOOLS.has(toolName)) {
        state.hadCommandTool = true
        const command = nonEmptyString(call?.args?.command) ? call.args.command.trim() : toolName
        state.commandRuns.push({
          command: headText(command, 200),
          isError,
          output: tailText(outputText.trim(), MAX_COMMAND_OUTPUT_CHARS),
        })
        if (state.commandRuns.length > MAX_COMMAND_RUNS) state.commandRuns.shift()
      }
      return
    }

    if (type === 'assistant/message') {
      const text = textFromBlocks(event.data?.message?.content)
      if (text.trim() !== '') state.lastAssistantText = headText(text, MAX_ASSISTANT_SUMMARY_CHARS)
    }
  }

  return {
    observeSessionEvent,
    getState(sessionId) {
      return turns.get(String(sessionId))
    },
    deleteSession(sessionId) {
      turns.delete(String(sessionId))
    },
    clear() {
      turns.clear()
      pendingCalls.clear()
    },
  }
}

export async function runAutoVerifyOnTurnStopping({
  ctx,
  agent,
  signal,
  tracker,
  readSettings,
  sessionRolesEnabled,
  isConfiguredRole,
  consumeDailyRoleCall,
  callReviewModel,
  reportWarning,
  runGit = defaultRunGit,
}) {
  if (!agent?.session || agent.session.id === undefined || agent.session.id === null) {
    return false
  }
  if ((agent.session.header?.delegationDepth ?? 0) !== 0 || agent.session.header?.origin === 'subagent') {
    return false
  }

  const sessionId = String(agent.session.id)
  const state = tracker.getState(sessionId)
  if (state === undefined || state.usedFinalRole) return false
  if (!state.hadFileMutation && !state.hadCommandTool) return false

  let settings
  try {
    settings = await readSettings()
  } catch (error) {
    reportWarning(ctx, error)
    return false
  }

  const autoVerify = normalizeAutoVerify(settings.autoVerify)
  if (!autoVerify.enabled) return false
  if (!isConfiguredRole(settings.review)) return false
  if ((await sessionRolesEnabled(sessionId)) !== true) return false

  const currentModel = typeof agent.model?.current === 'function' ? agent.model.current() : undefined
  if (
    currentModel !== undefined
    && currentModel.provider === settings.review.provider
    && currentModel.model === settings.review.model
  ) {
    return false
  }

  const cwd = resolveSessionCwd(ctx, agent) || state.cwd
  await state.baselinePromise
  const gitStatus = cwd !== '' ? await runGit(cwd, ['status', '--porcelain']) : null

  if (!state.hadFileMutation) {
    const hasNewGitChanges = gitStatus !== null
      && state.baselineGitStatus !== null
      && gitStatus !== state.baselineGitStatus
    if (!hasNewGitChanges) return false
  }

  let gitDiff = null
  if (cwd !== '' && gitStatus !== null) {
    gitDiff = await runGit(cwd, ['diff', 'HEAD', '--unified=3'])
    if (gitDiff === null) gitDiff = await runGit(cwd, ['diff', '--unified=3'])
  }

  const untrackedExcerpts = []
  const previewTargets = new Set(parseUntrackedPaths(gitStatus))
  if (gitDiff === null) {
    for (const path of state.editedFiles.keys()) previewTargets.add(path)
  }
  for (const target of [...previewTargets].slice(0, 4)) {
    const content = await readSafeExcerpt(cwd, target, MAX_UNTRACKED_FILE_CHARS)
    if (content !== '') untrackedExcerpts.push({ path: target, content })
  }

  const material = buildVerifyMaterial({
    userPrompt: state.userPrompt,
    gitStatus,
    gitDiff,
    editedFiles: [...state.editedFiles.values()],
    untrackedExcerpts,
    commandRuns: state.commandRuns,
    lastAssistantText: state.lastAssistantText,
  })

  try {
    await consumeDailyRoleCall(settings, 'review')
  } catch (error) {
    reportWarning(ctx, new Error(`自动核实跳过：${error instanceof Error ? error.message : String(error)}`))
    return false
  }

  let rawAnswer
  try {
    rawAnswer = await callReviewModel(ctx, settings.review, AUTO_VERIFY_SYSTEM, material, signal)
  } catch (error) {
    if (signal?.aborted) throw error
    reportWarning(ctx, new Error(`自动核实调用失败（已放行）：${error instanceof Error ? error.message : String(error)}`))
    return false
  }

  const decision = parseVerifyDecision(rawAnswer)
  if (decision === null) {
    reportWarning(ctx, new Error('自动核实返回格式不可解析（已放行）'))
    return false
  }
  if (decision.verdict === 'PASS') return false

  if (state.retryCount < autoVerify.maxRetries) {
    state.retryCount += 1
    const text = formatSteerMessage(decision, state.retryCount, autoVerify.maxRetries)
    agent.steer({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: {
        kind: 'model-roles-verify',
        form: 'notice',
        summary: `自动核实未通过（第 ${state.retryCount}/${autoVerify.maxRetries} 次），要求返工`,
      },
    })
    return true
  }

  const exhaustedText = formatExhaustedNotice(decision, autoVerify.maxRetries)
  try {
    if (typeof agent.session.append === 'function') {
      agent.session.append('user/message', {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: exhaustedText }],
        source: {
          kind: 'model-roles-verify',
          form: 'notice',
          summary: `自动核实仍未通过（已达 ${autoVerify.maxRetries} 次上限），请查看问题清单`,
        },
      }, { surfaceOp: 'append' })
    }
  } catch (error) {
    reportWarning(ctx, new Error(`写入自动核实结果失败：${error instanceof Error ? error.message : String(error)}`))
  }
  return false
}
