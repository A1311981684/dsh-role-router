import { registerHooks } from 'node:module'

let registered = false

export function registerDshToolsStub() {
  if (registered) return
  registered = true
  const stubUrl = new URL('./dsh-tools-pipeline-stub.js', import.meta.url).href
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@deepseek-ai/dsh-tools/pipeline') {
        return { url: stubUrl, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
}
