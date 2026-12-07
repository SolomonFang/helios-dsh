/** Resolve a Host-owned module from the DSH installation that owns this process. */
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'

/** The experimental plugin-record writer exported by the Host's own dsh-session. */
export type AppendPluginRecord = (session: unknown, type: string, data: unknown) => number

/**
 * Load `appendPluginRecord` from the Host's copy of `@deepseek-ai/dsh-session`.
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
      const module = require('@deepseek-ai/dsh-session') as { appendPluginRecord?: AppendPluginRecord }
      if (typeof module.appendPluginRecord === 'function') return module.appendPluginRecord
    } catch {
      // Try the next anchor.
    }
  }
  return undefined
}
