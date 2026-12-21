export class NativeToolRegistry {
  constructor() {
    this.tools = new Map()
  }

  register(tool) {
    if (this.tools.has(tool.name)) {
      throw new Error(`tool "${tool.name}" is already registered`)
    }
    this.tools.set(tool.name, tool)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name)
    }
  }

  include() {
    return () => {}
  }

  get(name, scope) {
    if (scope !== undefined && this.getAll(scope).every((tool) => tool.name !== name)) {
      return undefined
    }
    return this.tools.get(name)
  }

  getAll(scope) {
    const all = [...this.tools.values()]
    if (scope === undefined) return all
    return all
  }
}

export class AgentToolRegistry extends NativeToolRegistry {
  constructor() {
    super()
    this.added = new WeakMap()
  }

  get(name, scope) {
    if (scope !== undefined && this.added.get(scope)?.has(name) !== true) return undefined
    return this.tools.get(name)
  }

  getAll(scope) {
    const all = [...this.tools.values()]
    if (scope === undefined) return all
    const names = this.added.get(scope)
    if (names === undefined) return []
    return all.filter((tool) => names.has(tool.name))
  }

  set(agent, names) {
    const registered = new Set(this.tools.keys())
    const unknown = names.filter((name) => !registered.has(name))
    if (unknown.length > 0) {
      throw new Error(`cannot add unregistered tool${unknown.length > 1 ? 's' : ''} ${unknown.map((name) => `"${name}"`).join(', ')} to an Agent`)
    }
    this.added.set(agent, new Set(names))
  }
}
