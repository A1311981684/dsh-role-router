import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { registerDshToolsStub } from './support/register-dsh-tools-stub.js'

registerDshToolsStub()
const { apply, inject } = await import('../lib/index.js')

const ROUTES = {
  settings: '/model-roles/settings',
  pricingFetch: '/model-roles/pricing/fetch',
  pricingAi: '/model-roles/pricing/ai',
  sessionPolicy: '/model-roles/session-policy',
}

const ROLE_CONFIG = {
  review: { provider: 'test-provider', model: 'review-model' },
  verify_facts: { provider: 'test-provider', model: 'verify-model' },
  diagnose: { provider: 'test-provider', model: 'diagnose-model' },
  quick: { provider: 'test-provider', model: 'quick-model' },
  final: { provider: 'test-provider', model: 'final-model' },
}

let sequence = 0

function uniqueId(prefix) {
  sequence += 1
  return `${prefix}-${process.pid}-${sequence}`
}

function settingsBody(roles = {}) {
  return {
    schemaVersion: 1,
    router: { enabled: false },
    autoVerify: { enabled: false, maxRetries: 2 },
    dailyLimit: 25,
    ...roles,
  }
}

function makeAgent(sessionId) {
  return {
    id: sessionId,
    session: {
      id: sessionId,
      header: { cwd: '/tmp/repo', delegationDepth: 0, origin: 'user' },
    },
    options: {},
    model: {
      current: () => undefined,
      select() {},
    },
  }
}

function toolNames(registry, scope) {
  return registry.getAll(scope).map((tool) => tool.name).sort()
}

function createHarness({ agents = [] } = {}) {
  const routes = new Map()
  const tapIndexTransforms = []
  const listeners = new Map()
  const effects = []
  const includedRegistries = []
  const liveAgents = [...agents]
  const warnings = []
  let includeDisposed = false

  const ctx = {
    tools: {
      include(registry) {
        includedRegistries.push(registry)
        let disposed = false
        return () => {
          if (disposed) return
          disposed = true
          includeDisposed = true
        }
      },
      register() {
        throw new Error('ctx.tools.register() 不应再被调用')
      },
    },
    systemPrompt: {
      getSectionOrder: () => 2800,
      section: () => () => {},
    },
    llm: {
      listProviders: () => [],
      providers: () => [],
      listModels: async () => [],
      resolveModelInfo: async () => ({}),
      resolveCallConfig: async () => ({}),
      async *stream() {},
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        let disposed = false
        return () => {
          if (disposed) return
          disposed = true
          if (routes.get(route.path) === route) routes.delete(route.path)
        }
      },
      tapIndex(transform) {
        tapIndexTransforms.push(transform)
        let disposed = false
        return () => {
          if (disposed) return
          disposed = true
          const index = tapIndexTransforms.indexOf(transform)
          if (index >= 0) tapIndexTransforms.splice(index, 1)
        }
      },
    },
    agents: {
      list: () => [...liveAgents],
      get: (id) => liveAgents.find((agent) => String(agent?.session?.id) === String(id)),
    },
    effect(callback) {
      const cleanup = callback()
      let disposed = false
      const disposer = () => {
        if (disposed) return
        disposed = true
        if (typeof cleanup === 'function') cleanup()
      }
      effects.push({ disposer })
      return disposer
    },
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      let disposed = false
      return () => {
        if (disposed) return
        disposed = true
        const list = listeners.get(event) ?? []
        const index = list.indexOf(fn)
        if (index >= 0) list.splice(index, 1)
      }
    },
  }

  return {
    ctx,
    routes,
    warnings,
    get registry() {
      return includedRegistries.at(-1)
    },
    get includeDisposed() {
      return includeDisposed
    },
    addAgent(agent) {
      liveAgents.push(agent)
    },
    listenerCount(event) {
      return (listeners.get(event) ?? []).length
    },
    async emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) {
        await fn(...args)
      }
    },
    async dispose() {
      for (const { disposer } of [...effects].reverse()) disposer()
    },
    token() {
      const transform = tapIndexTransforms.at(-1)
      assert.equal(typeof transform, 'function', 'tapIndex 应注入 meta token')
      const html = transform('<html><head></head></html>')
      const match = /<meta name="dsh-model-roles-token" content="([^"]+)">/.exec(html)
      assert.ok(match, 'index.html 应包含 token meta')
      return match[1]
    },
  }
}

function makeRequest({ method = 'GET', url, headers = {}, body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    url,
    headers: { host: 'localhost', ...headers },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function makeResponse() {
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    headersSent: false,
    writeHead(statusCode, headers = {}) {
      res.statusCode = statusCode
      res.headers = headers
      res.headersSent = true
    },
    end(chunk = '') {
      if (chunk) res.body += String(chunk)
    },
  }
  return res
}

async function callRoute(harness, path, options = {}) {
  const route = harness.routes.get(path)
  assert.ok(route, `路由 ${path} 应已注册`)
  const req = makeRequest({ url: path, ...options })
  const res = makeResponse()
  await route.handler(req, res)
  return {
    status: res.statusCode,
    json: res.body === '' ? null : JSON.parse(res.body),
  }
}

function tokenHeaders(harness) {
  return { 'x-dsh-model-roles-token': harness.token() }
}

async function writeSettings(dir, roles) {
  await writeFile(join(dir, 'settings.json'), JSON.stringify(settingsBody(roles)))
}

async function withTempHome(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-model-roles-dsh03-'))
  const previous = process.env.DSH_MODEL_ROLES_DIR
  process.env.DSH_MODEL_ROLES_DIR = dir
  try {
    return await fn(dir)
  } finally {
    if (previous === undefined) delete process.env.DSH_MODEL_ROLES_DIR
    else process.env.DSH_MODEL_ROLES_DIR = previous
    await rm(dir, { recursive: true, force: true })
  }
}

async function saveSettings(harness, roles) {
  return callRoute(harness, ROUTES.settings, {
    method: 'POST',
    headers: tokenHeaders(harness),
    body: settingsBody(roles),
  })
}

async function toggleSession(harness, sessionId, enabled) {
  return callRoute(harness, ROUTES.sessionPolicy, {
    method: 'POST',
    headers: tokenHeaders(harness),
    body: { sessionId, enabled },
  })
}

test('DSH 0.3: 四条路由声明 auth required，inject 使用 agents 而非 connection', async () => {
  await withTempHome(async (dir) => {
    await writeSettings(dir, { review: ROLE_CONFIG.review })
    const harness = createHarness()
    await apply(harness.ctx, {})

    assert.ok(inject.includes('agents'))
    assert.ok(!inject.includes('connection'))
    assert.equal(harness.routes.size, 4)
    assert.deepEqual([...harness.routes.keys()].sort(), Object.values(ROUTES).sort())
    for (const [path, route] of harness.routes) {
      assert.equal(route.kind, 'exact', `${path} 应为 exact 路由`)
      assert.equal(route.auth, 'required', `${path} 应显式声明 auth: 'required'`)
    }
    await harness.dispose()
  })
})

test('DSH 0.3: 只配置 review 时 registry 只注册 review 和 billing', async () => {
  await withTempHome(async (dir) => {
    await writeSettings(dir, { review: ROLE_CONFIG.review })
    const harness = createHarness()
    await apply(harness.ctx, {})
    const registry = harness.registry

    assert.ok(registry, '应通过 ctx.tools.include 引入 registry')
    assert.deepEqual(toolNames(registry), ['billing', 'review'])
    assert.ok(registry.get('review'))
    assert.ok(registry.get('billing'))
    for (const name of ['switch_role', 'quick_answer', 'verify_facts', 'diagnose']) {
      assert.equal(registry.get(name), undefined, `${name} 不应注册`)
    }
    await harness.dispose()
  })
})

test('DSH 0.3: 会话开关按 Agent 设置可见工具，两个会话互不影响', async () => {
  await withTempHome(async (dir) => {
    await writeSettings(dir, {
      review: ROLE_CONFIG.review,
      final: ROLE_CONFIG.final,
      quick: ROLE_CONFIG.quick,
    })
    const agentA = makeAgent(uniqueId('toggle-a'))
    const agentB = makeAgent(uniqueId('toggle-b'))
    const harness = createHarness({ agents: [agentA, agentB] })
    await apply(harness.ctx, {})
    const registry = harness.registry
    const allNames = toolNames(registry)

    assert.deepEqual(toolNames(registry, agentA), allNames)
    assert.deepEqual(toolNames(registry, agentB), allNames)

    let response = await toggleSession(harness, agentA.session.id, false)
    assert.equal(response.status, 200)
    assert.deepEqual(toolNames(registry, agentA), [])
    assert.deepEqual(toolNames(registry, agentB), allNames)
    assert.equal(registry.get('review', agentA), undefined)
    assert.ok(registry.get('review', agentB))

    response = await callRoute(harness, ROUTES.sessionPolicy, {
      method: 'GET',
      url: `${ROUTES.sessionPolicy}?sessionId=${encodeURIComponent(agentA.session.id)}`,
      headers: tokenHeaders(harness),
    })
    assert.equal(response.status, 200)
    assert.equal(response.json.enabled, false)

    await toggleSession(harness, agentA.session.id, true)
    await toggleSession(harness, agentB.session.id, false)
    assert.deepEqual(toolNames(registry, agentA), allNames)
    assert.deepEqual(toolNames(registry, agentB), [])

    await toggleSession(harness, agentA.session.id, false)
    await toggleSession(harness, agentB.session.id, true)
    assert.deepEqual(toolNames(registry, agentA), [])
    assert.deepEqual(toolNames(registry, agentB), allNames)
    await harness.dispose()
  })
})

test('DSH 0.3: 设置保存增删工具并刷新所有 Agent，重复保存不重复注册', async () => {
  await withTempHome(async (dir) => {
    await writeSettings(dir, { review: ROLE_CONFIG.review })
    const agentA = makeAgent(uniqueId('settings-a'))
    const agentB = makeAgent(uniqueId('settings-b'))
    const harness = createHarness({ agents: [agentA, agentB] })
    await apply(harness.ctx, {})
    const registry = harness.registry

    assert.deepEqual(toolNames(registry), ['billing', 'review'])
    assert.deepEqual(toolNames(registry, agentA), ['billing', 'review'])
    assert.deepEqual(toolNames(registry, agentB), ['billing', 'review'])

    await toggleSession(harness, agentB.session.id, false)
    assert.deepEqual(toolNames(registry, agentB), [])

    let response = await saveSettings(harness, {
      review: ROLE_CONFIG.review,
      quick: ROLE_CONFIG.quick,
    })
    assert.equal(response.status, 200)
    assert.deepEqual(toolNames(registry), ['billing', 'quick_answer', 'review'])
    assert.deepEqual(toolNames(registry, agentA), ['billing', 'quick_answer', 'review'])
    assert.deepEqual(toolNames(registry, agentB), [])

    response = await saveSettings(harness, { quick: ROLE_CONFIG.quick })
    assert.equal(response.status, 200)
    assert.deepEqual(toolNames(registry), ['billing', 'quick_answer'])
    assert.deepEqual(toolNames(registry, agentA), ['billing', 'quick_answer'])
    assert.deepEqual(toolNames(registry, agentB), [])
    assert.equal(registry.get('review'), undefined)
    assert.equal(registry.get('review', agentA), undefined)

    const quickBefore = registry.get('quick_answer')
    response = await saveSettings(harness, { quick: ROLE_CONFIG.quick })
    assert.equal(response.status, 200)
    assert.equal(registry.get('quick_answer'), quickBefore)
    assert.deepEqual(toolNames(registry), ['billing', 'quick_answer'])
    assert.deepEqual(toolNames(registry, agentA), ['billing', 'quick_answer'])
    assert.deepEqual(toolNames(registry, agentB), [])
    await harness.dispose()
  })
})

test('DSH 0.3: 已存在 Agent 与 agent/created 新 Agent 都得到正确可见集合', async () => {
  await withTempHome(async (dir) => {
    await writeSettings(dir, { review: ROLE_CONFIG.review, quick: ROLE_CONFIG.quick })
    const existing = makeAgent(uniqueId('existing'))
    const harness = createHarness({ agents: [existing] })
    await apply(harness.ctx, {})
    const registry = harness.registry
    const allNames = toolNames(registry)

    assert.deepEqual(toolNames(registry, existing), allNames)

    const created = makeAgent(uniqueId('created'))
    assert.deepEqual(toolNames(registry, created), [])
    harness.addAgent(created)
    await harness.emit('agent/created', { agent: created, source: 'fresh' })
    assert.deepEqual(toolNames(registry, created), allNames)

    const disabled = makeAgent(uniqueId('created-disabled'))
    const toggle = await toggleSession(harness, disabled.session.id, false)
    assert.equal(toggle.status, 200)
    harness.addAgent(disabled)
    await harness.emit('agent/created', { agent: disabled, source: 'fresh' })
    assert.deepEqual(toolNames(registry, disabled), [])

    assert.deepEqual(toolNames(registry, existing), allNames)
    await harness.dispose()
  })
})

test('DSH 0.3: 路由处理器不再依赖 ctx.connection / requestRejection', async () => {
  await withTempHome(async (dir) => {
    await writeSettings(dir, { review: ROLE_CONFIG.review })
    const harness = createHarness()
    Object.defineProperty(harness.ctx, 'connection', {
      configurable: true,
      get() {
        throw new Error('不应访问 ctx.connection')
      },
    })
    await apply(harness.ctx, {})
    const headers = tokenHeaders(harness)

    let response = await callRoute(harness, ROUTES.settings, { method: 'GET', headers })
    assert.equal(response.status, 200)
    assert.ok(response.json.settings)

    response = await callRoute(harness, ROUTES.settings, {
      method: 'POST',
      headers,
      body: settingsBody({ review: ROLE_CONFIG.review }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(response.json, { ok: true })

    response = await callRoute(harness, ROUTES.pricingFetch, {
      method: 'GET',
      url: ROUTES.pricingFetch,
      headers,
    })
    assert.equal(response.status, 400)
    assert.match(response.json.error, /provider/)

    response = await callRoute(harness, ROUTES.pricingAi, {
      method: 'POST',
      url: ROUTES.pricingAi,
      headers,
      body: {},
    })
    assert.equal(response.status, 400)
    assert.match(response.json.error, /provider/)

    const sessionId = uniqueId('route-session')
    response = await callRoute(harness, ROUTES.sessionPolicy, {
      method: 'GET',
      url: `${ROUTES.sessionPolicy}?sessionId=${encodeURIComponent(sessionId)}`,
      headers,
    })
    assert.equal(response.status, 200)
    assert.equal(response.json.enabled, true)

    response = await callRoute(harness, ROUTES.settings, {
      method: 'GET',
      headers: { 'x-dsh-model-roles-token': 'invalid' },
    })
    assert.equal(response.status, 401)
    assert.doesNotMatch(response.json.error, /宿主未提供连接认证/)

    response = await callRoute(harness, ROUTES.sessionPolicy, {
      method: 'POST',
      headers: { ...headers, origin: 'http://evil.example' },
      body: { sessionId, enabled: false },
    })
    assert.equal(response.status, 403)
    assert.match(response.json.error, /来源/)
    await harness.dispose()
  })
})

test('DSH 0.3: 插件 dispose 时注销工具、registry 引入和 agent/created 监听', async () => {
  await withTempHome(async (dir) => {
    await writeSettings(dir, { review: ROLE_CONFIG.review })
    const harness = createHarness()
    await apply(harness.ctx, {})
    const registry = harness.registry

    assert.deepEqual(toolNames(registry), ['billing', 'review'])
    assert.equal(harness.listenerCount('agent/created'), 1)

    await harness.dispose()
    assert.deepEqual(registry.getAll(), [])
    assert.equal(harness.includeDisposed, true)
    assert.equal(harness.listenerCount('agent/created'), 0)
  })
})
