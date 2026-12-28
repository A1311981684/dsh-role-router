import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildVerifyMaterial,
  createTurnVerifyTracker,
  parseVerifyDecision,
  runAutoVerifyOnTurnStopping,
} from '../lib/auto-verify.js'
import { registerDshToolsStub } from './support/register-dsh-tools-stub.js'

registerDshToolsStub()
const { apply, buildModelRolesPrompt, normalizeSettings, validateSettingsInput } = await import('../lib/index.js')

function makeSession(overrides = {}) {
  const appended = []
  return {
    id: 'sess-1',
    header: {
      cwd: '/tmp/repo',
      delegationDepth: 0,
      origin: 'user',
      ...(overrides.header ?? {}),
    },
    appended,
    append(type, data, options) {
      appended.push({ type, data, options })
      return { seq: appended.length }
    },
  }
}

function makeAgent(session, model = { provider: 'deepseek-official', model: 'deepseek-flash' }) {
  const steered = []
  let currentModel = model
  return {
    session,
    steered,
    model: {
      current: () => currentModel,
      select: (next) => { currentModel = next },
    },
    steer(msg) {
      steered.push(msg)
    },
  }
}

test('normalizeSettings & validateSettingsInput handle autoVerify defaults and bounds', () => {
  const legacy = normalizeSettings({
    router: { enabled: true },
    review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
  })
  assert.deepEqual(legacy.autoVerify, { enabled: false, maxRetries: 2 })

  const valid = validateSettingsInput({
    router: { enabled: true },
    autoVerify: { enabled: true, maxRetries: 3 },
    dailyLimit: 25,
  })
  assert.deepEqual(valid.autoVerify, { enabled: true, maxRetries: 3 })

  assert.throws(() => validateSettingsInput({ autoVerify: { enabled: 'yes' } }), /布尔值/)
  assert.throws(() => validateSettingsInput({ autoVerify: { enabled: true, maxRetries: 0 } }), /1~5/)
  assert.throws(() => validateSettingsInput({ autoVerify: { enabled: true, extra: 1 } }), /不支持/)
})

test('parseVerifyDecision parses raw/fenced JSON and rejects malformed output', () => {
  assert.deepEqual(
    parseVerifyDecision('{"verdict":"pass","summary":"没问题","issues":["ignored"]}'),
    { verdict: 'PASS', summary: '没问题', issues: [] },
  )
  assert.deepEqual(
    parseVerifyDecision('```json\n{"verdict":"FAIL","summary":"漏改测试","issues":["补单测"]}\n```'),
    { verdict: 'FAIL', summary: '漏改测试', issues: ['补单测'] },
  )
  assert.deepEqual(
    parseVerifyDecision('{"verdict":"FAIL","summary":"逻辑错误"}'),
    { verdict: 'FAIL', summary: '逻辑错误', issues: ['逻辑错误'] },
  )
  assert.equal(parseVerifyDecision('not json at all'), null)
})

test('skips pure Q&A and read-only bash without git changes', async () => {
  const tracker = createTurnVerifyTracker({
    runGit: async () => ' M existing.js\n',
  })
  const session = makeSession()
  const agent = makeAgent(session)
  let reviewCalls = 0

  tracker.observeSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  tracker.observeSessionEvent(session, {
    type: 'user/message',
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: '看看这个文件' }] },
  })
  tracker.observeSessionEvent(session, {
    type: 'tool/call',
    data: { callId: 'c1', name: 'bash', arguments: '{"command":"git status"}' },
  })
  tracker.observeSessionEvent(session, {
    type: 'tool/result',
    data: { message: { callId: 'c1', content: [{ type: 'text', text: '[exit code: 0]' }] } },
  })

  const steered = await runAutoVerifyOnTurnStopping({
    ctx: {},
    agent,
    tracker,
    readSettings: async () => ({
      autoVerify: { enabled: true, maxRetries: 2 },
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
    }),
    sessionRolesEnabled: async () => true,
    isConfiguredRole: (r) => Boolean(r?.provider && r?.model),
    consumeDailyRoleCall: async () => {},
    callReviewModel: async () => {
      reviewCalls += 1
      return '{"verdict":"PASS","summary":"ok","issues":[]}'
    },
    reportWarning: () => {},
    runGit: async () => ' M existing.js\n',
  })

  assert.equal(steered, false)
  assert.equal(reviewCalls, 0)
})

test('triggers when bash mutates git status and steers up to maxRetries then stops with notice', async () => {
  let statusCalls = 0
  const runGit = async (_cwd, args) => {
    if (args[0] === 'status') {
      statusCalls += 1
      return statusCalls === 1 ? '' : ' M app.js\n'
    }
    if (args[0] === 'diff') return 'diff --git a/app.js b/app.js\n+broken()\n'
    return ''
  }
  const tracker = createTurnVerifyTracker({ runGit })
  const session = makeSession()
  const agent = makeAgent(session)

  tracker.observeSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  tracker.observeSessionEvent(session, {
    type: 'user/message',
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: '修复 app.js' }] },
  })
  tracker.observeSessionEvent(session, {
    type: 'tool/call',
    data: { callId: 'c1', name: 'bash', arguments: '{"command":"sed -i ... app.js"}' },
  })
  tracker.observeSessionEvent(session, {
    type: 'tool/result',
    data: { message: { callId: 'c1', content: [{ type: 'text', text: '[exit code: 0]' }] } },
  })

  const deps = {
    ctx: {},
    agent,
    tracker,
    readSettings: async () => ({
      autoVerify: { enabled: true, maxRetries: 2 },
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
    }),
    sessionRolesEnabled: async () => true,
    isConfiguredRole: (r) => Boolean(r?.provider && r?.model),
    consumeDailyRoleCall: async () => {},
    callReviewModel: async () => '{"verdict":"FAIL","summary":"缺少空值保护","issues":["app.js 未处理 null 输入"]}',
    reportWarning: () => {},
    runGit,
  }

  assert.equal(await runAutoVerifyOnTurnStopping(deps), true)
  assert.equal(agent.steered.length, 1)
  assert.match(agent.steered[0].content[0].text, /第 1\/2 次/)

  assert.equal(await runAutoVerifyOnTurnStopping(deps), true)
  assert.equal(agent.steered.length, 2)
  assert.match(agent.steered[1].content[0].text, /第 2\/2 次/)

  // 3rd failure exceeds maxRetries=2 -> does not steer, appends user-visible notice
  assert.equal(await runAutoVerifyOnTurnStopping(deps), false)
  assert.equal(agent.steered.length, 2)
  assert.equal(session.appended.length, 1)
  assert.equal(session.appended[0].type, 'user/message')
  assert.equal(session.appended[0].data.source.form, 'notice')
  assert.match(session.appended[0].data.content[0].text, /app\.js 未处理 null 输入/)
})

test('skips auto-verify when current main model already matches review model', async () => {
  const tracker = createTurnVerifyTracker({ runGit: async () => '' })
  const session = makeSession()
  const agent = makeAgent(session, { provider: 'xinliu-openai', model: 'gpt-6.2-astra' })
  let called = false

  tracker.observeSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  tracker.observeSessionEvent(session, {
    type: 'tool/call',
    data: { callId: 'e1', name: 'edit', arguments: '{"file_path":"a.js"}' },
  })
  tracker.observeSessionEvent(session, {
    type: 'tool/result',
    data: { message: { callId: 'e1', content: [{ type: 'text', text: 'ok' }] } },
  })

  const steered = await runAutoVerifyOnTurnStopping({
    ctx: {},
    agent,
    tracker,
    readSettings: async () => ({
      autoVerify: { enabled: true, maxRetries: 2 },
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
    }),
    sessionRolesEnabled: async () => true,
    isConfiguredRole: (r) => Boolean(r?.provider && r?.model),
    consumeDailyRoleCall: async () => {},
    callReviewModel: async () => {
      called = true
      return '{"verdict":"FAIL","summary":"x","issues":["y"]}'
    },
    reportWarning: () => {},
    runGit: async () => '',
  })

  assert.equal(steered, false)
  assert.equal(called, false)
})

test('uses workingDirectory.get(session) as cwd when triggering auto-verify', async () => {
  const session = makeSession({ header: { cwd: '/tmp/header-repo' } })
  const agent = makeAgent(session)
  const tracker = createTurnVerifyTracker({ runGit: async () => '' })
  const requestedServices = []
  const getCalls = []
  const serviceCwd = '/tmp/service-repo'
  const ctx = {
    get(name) {
      requestedServices.push(name)
      return {
        get(sessionArg) {
          getCalls.push(sessionArg)
          return serviceCwd
        },
      }
    },
  }

  tracker.observeSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  tracker.observeSessionEvent(session, {
    type: 'tool/call',
    data: { callId: 'e1', name: 'edit', arguments: '{"file_path":"a.js"}' },
  })
  tracker.observeSessionEvent(session, {
    type: 'tool/result',
    data: { message: { callId: 'e1', content: [{ type: 'text', text: 'ok' }] } },
  })

  const gitCalls = []
  let reviewCalls = 0
  const steered = await runAutoVerifyOnTurnStopping({
    ctx,
    agent,
    tracker,
    readSettings: async () => ({
      autoVerify: { enabled: true, maxRetries: 2 },
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
    }),
    sessionRolesEnabled: async () => true,
    isConfiguredRole: (role) => Boolean(role?.provider && role?.model),
    consumeDailyRoleCall: async () => {},
    callReviewModel: async () => {
      reviewCalls += 1
      return '{"verdict":"PASS","summary":"ok","issues":[]}'
    },
    reportWarning: () => {},
    runGit: async (cwd, args) => {
      gitCalls.push({ cwd, args })
      if (args[0] === 'status') return ' M a.js\n'
      if (args[0] === 'diff') return 'diff --git a/a.js b/a.js\n+fixed\n'
      return ''
    },
  })

  assert.equal(steered, false)
  assert.equal(reviewCalls, 1)
  assert.deepEqual(requestedServices, ['workingDirectory'])
  assert.equal(getCalls.length, 1)
  assert.equal(getCalls[0], session)
  assert.ok(gitCalls.length >= 2)
  assert.ok(gitCalls.every((call) => call.cwd === serviceCwd))
  assert.deepEqual(gitCalls.map((call) => call.args[0]), ['status', 'diff'])
})

test('falls back to session.header.cwd when workingDirectory is missing, empty, or throws', async () => {
  const headerCwd = '/tmp/header-fallback'
  const cases = [
    { name: 'missing service', ctx: {} },
    { name: 'empty result', ctx: { get: () => ({ get: () => '' }) } },
    { name: 'blank result', ctx: { get: () => ({ get: () => '   ' }) } },
    { name: 'service error', ctx: { get: () => ({ get: () => { throw new Error('unavailable') } }) } },
  ]

  for (const { name, ctx } of cases) {
    const session = makeSession({ header: { cwd: headerCwd } })
    const agent = makeAgent(session)
    const tracker = createTurnVerifyTracker({ runGit: async () => '' })
    const gitCalls = []

    tracker.observeSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
    tracker.observeSessionEvent(session, {
      type: 'tool/call',
      data: { callId: 'e1', name: 'edit', arguments: '{"file_path":"a.js"}' },
    })
    tracker.observeSessionEvent(session, {
      type: 'tool/result',
      data: { message: { callId: 'e1', content: [{ type: 'text', text: 'ok' }] } },
    })

    const steered = await runAutoVerifyOnTurnStopping({
      ctx,
      agent,
      tracker,
      readSettings: async () => ({
        autoVerify: { enabled: true, maxRetries: 2 },
        review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
      }),
      sessionRolesEnabled: async () => true,
      isConfiguredRole: (role) => Boolean(role?.provider && role?.model),
      consumeDailyRoleCall: async () => {},
      callReviewModel: async () => '{"verdict":"PASS","summary":"ok","issues":[]}',
      reportWarning: () => {},
      runGit: async (cwd, args) => {
        gitCalls.push({ cwd, args })
        if (args[0] === 'status') return ' M a.js\n'
        if (args[0] === 'diff') return 'diff --git a/a.js b/a.js\n+fixed\n'
        return ''
      },
    })

    assert.equal(steered, false, name)
    assert.equal(gitCalls.length, 2, name)
    assert.ok(gitCalls.every((call) => call.cwd === headerCwd), name)
  }
})

test('resolves cwd without accessing wd.current', async () => {
  const session = makeSession({ header: { cwd: '/tmp/header-repo' } })
  const agent = makeAgent(session)
  const tracker = createTurnVerifyTracker({ runGit: async () => '' })
  const serviceCwd = '/tmp/service-repo'
  let currentAccessed = false
  const service = {
    get: () => serviceCwd,
  }
  Object.defineProperty(service, 'current', {
    get() {
      currentAccessed = true
      throw new Error('wd.current 不应被访问')
    },
  })

  tracker.observeSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  tracker.observeSessionEvent(session, {
    type: 'tool/call',
    data: { callId: 'e1', name: 'edit', arguments: '{"file_path":"a.js"}' },
  })
  tracker.observeSessionEvent(session, {
    type: 'tool/result',
    data: { message: { callId: 'e1', content: [{ type: 'text', text: 'ok' }] } },
  })

  const gitCalls = []
  const steered = await runAutoVerifyOnTurnStopping({
    ctx: { get: (name) => (name === 'workingDirectory' ? service : undefined) },
    agent,
    tracker,
    readSettings: async () => ({
      autoVerify: { enabled: true, maxRetries: 2 },
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
    }),
    sessionRolesEnabled: async () => true,
    isConfiguredRole: (role) => Boolean(role?.provider && role?.model),
    consumeDailyRoleCall: async () => {},
    callReviewModel: async () => '{"verdict":"PASS","summary":"ok","issues":[]}',
    reportWarning: () => {},
    runGit: async (cwd, args) => {
      gitCalls.push({ cwd, args })
      if (args[0] === 'status') return ' M a.js\n'
      if (args[0] === 'diff') return 'diff --git a/a.js b/a.js\n+fixed\n'
      return ''
    },
  })

  assert.equal(steered, false)
  assert.equal(currentAccessed, false)
  assert.equal(gitCalls.length, 2)
  assert.ok(gitCalls.every((call) => call.cwd === serviceCwd))
})

test('fail-open when review model throws or daily limit is reached', async () => {
  const tracker = createTurnVerifyTracker({ runGit: async () => '' })
  const session = makeSession()
  const agent = makeAgent(session)
  const warnings = []

  tracker.observeSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  tracker.observeSessionEvent(session, {
    type: 'tool/call',
    data: { callId: 'w1', name: 'write', arguments: '{"file_path":"new.js"}' },
  })
  tracker.observeSessionEvent(session, {
    type: 'tool/result',
    data: { message: { callId: 'w1', content: [{ type: 'text', text: 'Created' }] } },
  })

  const steeredErr = await runAutoVerifyOnTurnStopping({
    ctx: {},
    agent,
    tracker,
    readSettings: async () => ({
      autoVerify: { enabled: true, maxRetries: 2 },
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
    }),
    sessionRolesEnabled: async () => true,
    isConfiguredRole: (r) => Boolean(r?.provider && r?.model),
    consumeDailyRoleCall: async () => {},
    callReviewModel: async () => { throw new Error('upstream 503') },
    reportWarning: (_ctx, err) => warnings.push(err.message),
    runGit: async () => null,
  })
  assert.equal(steeredErr, false)
  assert.match(warnings[0], /upstream 503/)

  const steeredLimit = await runAutoVerifyOnTurnStopping({
    ctx: {},
    agent,
    tracker,
    readSettings: async () => ({
      autoVerify: { enabled: true, maxRetries: 2 },
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
    }),
    sessionRolesEnabled: async () => true,
    isConfiguredRole: (r) => Boolean(r?.provider && r?.model),
    consumeDailyRoleCall: async () => { throw new Error('今日角色调用已达上限 25 次') },
    callReviewModel: async () => '{"verdict":"FAIL","summary":"x","issues":["y"]}',
    reportWarning: (_ctx, err) => warnings.push(err.message),
    runGit: async () => null,
  })
  assert.equal(steeredLimit, false)
  assert.match(warnings[1], /上限/)
})

test('apply() integration wires session/event and agent/turn-stopping with real settings', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'dsh-model-roles-test-'))
  const prevHome = process.env.DSH_MODEL_ROLES_DIR
  process.env.DSH_MODEL_ROLES_DIR = tempHome
  try {
    await writeFile(join(tempHome, 'settings.json'), JSON.stringify({
      schemaVersion: 1,
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
      router: { enabled: false },
      autoVerify: { enabled: true, maxRetries: 2 },
      dailyLimit: 25,
    }))

    const listeners = new Map()
    const llmRequests = []
    const ctx = {
      tools: { include: () => () => {} },
      systemPrompt: {
        getSectionOrder: () => 2800,
        section: () => () => {},
      },
      llm: {
        providers: () => [],
        resolveCallConfig: async () => ({}),
        async *stream(req) {
          llmRequests.push(req)
          yield {
            type: 'text-delta',
            text: llmRequests.length === 1
              ? '{"verdict":"FAIL","summary":"漏掉边界","issues":["a.js 缺少空串判断"]}'
              : '{"verdict":"PASS","summary":"已修复","issues":[]}',
          }
          yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
      webServer: {
        register: () => () => {},
        tapIndex: () => () => {},
      },
      agents: { list: () => [] },
      effect: () => {},
      logger: { warn: () => {} },
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, [])
        listeners.get(event).push(fn)
        return () => {}
      },
    }

    await apply(ctx, {})

    const session = makeSession({ header: { cwd: '' } })
    const agent = makeAgent(session)
    const emit = async (eventName, ...args) => {
      for (const fn of listeners.get(eventName) ?? []) {
        await fn(...args)
      }
    }

    await emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
    await emit('session/event', session, {
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '修改 a.js' }] },
    })
    await emit('session/event', session, {
      type: 'tool/call',
      data: { callId: 't1', name: 'edit', arguments: '{"file_path":"a.js"}' },
    })
    await emit('session/event', session, {
      type: 'tool/result',
      data: {
        message: { callId: 't1', content: [{ type: 'text', text: 'updated' }] },
        meta: { path: 'a.js', diffs: [{ path: 'a.js', oldText: 'a', newText: 'b' }] },
      },
    })

    await emit('agent/turn-stopping', { agent, turn: 1, signal: new AbortController().signal })
    assert.equal(llmRequests.length, 1)
    assert.equal(llmRequests[0].model, 'gpt-6.2-astra')
    assert.equal(agent.steered.length, 1)
    assert.match(agent.steered[0].content[0].text, /a\.js 缺少空串判断/)

    // Worker fixes it and stops again -> 2nd verify passes
    await emit('agent/turn-stopping', { agent, turn: 1, signal: new AbortController().signal })
    assert.equal(llmRequests.length, 2)
    assert.equal(agent.steered.length, 1)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_MODEL_ROLES_DIR
    else process.env.DSH_MODEL_ROLES_DIR = prevHome
    await rm(tempHome, { recursive: true, force: true })
  }
})

test('buildModelRolesPrompt only includes configured roles and returns empty when none configured', () => {
  assert.equal(buildModelRolesPrompt({}), '')

  const reviewOnly = buildModelRolesPrompt({
    review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
  })
  assert.match(reviewOnly, /`review`/)
  assert.doesNotMatch(reviewOnly, /switch_role|quick_answer|verify_facts|diagnose/)

  const reviewAndFinal = buildModelRolesPrompt({
    review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
    final: { provider: 'xinliu-claude', model: 'claude-opus-5-5' },
  })
  assert.match(reviewAndFinal, /`review`/)
  assert.match(reviewAndFinal, /switch_role/)
  assert.doesNotMatch(reviewAndFinal, /quick_answer|verify_facts|diagnose/)
})

test('apply() only registers tools for configured roles and renders matching prompt section', async () => {
  const tempHome = await mkdtemp(join(tmpdir(), 'dsh-model-roles-dyn-'))
  const prevHome = process.env.DSH_MODEL_ROLES_DIR
  process.env.DSH_MODEL_ROLES_DIR = tempHome
  try {
    await writeFile(join(tempHome, 'settings.json'), JSON.stringify({
      schemaVersion: 1,
      review: { provider: 'xinliu-openai', model: 'gpt-6.2-astra' },
      router: { enabled: false },
      autoVerify: { enabled: true, maxRetries: 2 },
      dailyLimit: 25,
    }))

    const registeredTools = []
    let includedRegistry = null
    let promptSection = null
    const ctx = {
      tools: {
        include: (registry) => {
          includedRegistry = registry
          return () => {}
        },
      },
      systemPrompt: {
        getSectionOrder: () => 2800,
        section: (sec) => {
          promptSection = sec
          return () => {}
        },
      },
      llm: { providers: () => [], resolveCallConfig: async () => ({}), async *stream() {} },
      webServer: { register: () => () => {}, tapIndex: () => () => {} },
      agents: { list: () => [] },
      effect: () => {},
      logger: { warn: () => {} },
      on: () => () => {},
    }

    await apply(ctx, {})
    registeredTools.push(...includedRegistry.getAll().map((tool) => tool.name))
    assert.deepEqual(registeredTools.sort(), ['billing', 'review'])
    const promptText = promptSection.text()
    assert.match(promptText, /`review`/)
    assert.doesNotMatch(promptText, /switch_role|quick_answer|verify_facts|diagnose/)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_MODEL_ROLES_DIR
    else process.env.DSH_MODEL_ROLES_DIR = prevHome
    await rm(tempHome, { recursive: true, force: true })
  }
})

test('buildVerifyMaterial includes user prompt, diff fallback and command outputs', () => {
  const mat = buildVerifyMaterial({
    userPrompt: '修 bug',
    gitStatus: '',
    gitDiff: '',
    editedFiles: [{ path: 'x.js', toolName: 'edit', snippets: ['--- before\na\n+++ after\nb'] }],
    untrackedExcerpts: [],
    commandRuns: [{ command: 'node --test', isError: false, output: 'pass 5' }],
    lastAssistantText: '改好了',
  })
  assert.match(mat, /修 bug/)
  assert.match(mat, /x\.js/)
  assert.match(mat, /node --test/)
  assert.match(mat, /pass 5/)
})
