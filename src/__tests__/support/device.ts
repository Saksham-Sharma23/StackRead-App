import { registerHooks } from 'node:module'
import { existsSync, statSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

/*
 * Lets a test run the modules that ship, not a copy of their logic.
 *
 * Two things stop Node loading most of `src/`: imports without an extension,
 * which Metro resolves and Node does not, and native modules. This resolves the
 * first the way Metro does and replaces the second with whatever stand-in the
 * test gives. Import the module under test with `await import()` *after*
 * calling this, or it loads before the hooks exist.
 */

const SRC = new URL('../../', import.meta.url).href

/** Stand-ins, by package name or by path under `src/` without its extension. */
export function runOnFakeDevice(stubs: Record<string, Record<string, unknown>>): void {
  const store = ((globalThis as Record<string, unknown>).__deviceStubs ??= {}) as Record<string, unknown>
  Object.assign(store, stubs)
  ;(globalThis as Record<string, unknown>).__DEV__ ??= false

  const stubUrl = (name: string) => {
    const lines = Object.keys(stubs[name]).map((key) => `export const ${key} = m[${JSON.stringify(key)}]`)
    const code = `const m = globalThis.__deviceStubs[${JSON.stringify(name)}]\n${lines.join('\n')}`
    return `data:text/javascript,${encodeURIComponent(code)}`
  }

  registerHooks({
    resolve(specifier, context, next) {
      if (specifier in stubs) return { url: stubUrl(specifier), shortCircuit: true }
      if (specifier.startsWith('.') && context.parentURL?.startsWith(SRC)) {
        const url = new URL(specifier, context.parentURL).href
        const name = url.slice(SRC.length).replace(/\.tsx?$/, '')
        if (name in stubs) return { url: stubUrl(name), shortCircuit: true }
        const path = fileURLToPath(url)
        for (const candidate of [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`]) {
          if (existsSync(candidate) && statSync(candidate).isFile()) {
            return next(pathToFileURL(candidate).href, context)
          }
        }
      }
      try {
        return next(specifier, context)
      } catch (err) {
        // A file inside a package, named as Metro allows: without its extension.
        if (specifier.startsWith('.') || !specifier.includes('/')) throw err
        return next(`${specifier}.js`, context)
      }
    },
  })
}
