/** Resolve a Host-owned module from the DSH installation that owns this process. */
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'

/** The plugin-record writer exported by the Host's own session store. */
export type AppendPluginRecord = (session: unknown, type: string, data: unknown) => number

/**
 * Load `appendPluginRecord` from the Host's own session store.
 *
 * A bundled copy cannot be used: the function reaches the Session's private
 * `#appendRecord`, and a Session created by the Host's class copy throws
 * "Cannot read private member" when handed to another copy. Resolving from the
 * running CLI's entry keeps the module instance — and therefore the class
 * brand — identical to the Host's.
 */
export function hostAppendPluginRecord(): AppendPluginRecord | undefined {
  const anchors = new Set<string>()
  for (const candidate of process.argv.slice(1)) {
    if (!candidate) continue
    anchors.add(candidate)
    try {
      anchors.add(realpathSync(candidate))
    } catch {
      // Not a file path (flags, directories, missing entries); skip it.
    }
  }
  for (const anchor of anchors) {
    try {
      const require = createRequire(anchor)
      // 0.3 moved the writer to the session store; keep the old package as a
      // fallback so an older Host still provides a replayed card.
      for (const name of ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']) {
        try {
          const module = require(name) as { appendPluginRecord?: AppendPluginRecord }
          if (typeof module.appendPluginRecord === 'function') return module.appendPluginRecord
        } catch {
          // The package is absent for this Host generation; try the next name.
        }
      }
    } catch {
      // Try the next anchor.
    }
  }
  return undefined
}
