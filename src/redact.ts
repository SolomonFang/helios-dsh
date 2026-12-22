/**
 * Shared secret redaction for child-process output.
 *
 * init and preview commands inherit the Host environment, so a repository
 * script can print a token the operator never put in the repository profile.
 * Redact by key name from the merged environment, not only from `spec.env`.
 */
const secretKey = /(?:token|secret|password|passwd|credential|api[_-]?key|private[_-]?key)/i

export function secretValues(env: NodeJS.ProcessEnv | Record<string, string | undefined> | undefined): string[] {
  if (!env) return []
  const values = new Set<string>()
  for (const [key, value] of Object.entries(env)) {
    if (!secretKey.test(key) || typeof value !== 'string' || value.length < 4) continue
    values.add(value)
  }
  return [...values].sort((left, right) => right.length - left.length)
}

/** Replace every known secret value in output that may reach a run snapshot. */
export function redactSecrets(text: string, env?: Record<string, string | undefined>): string {
  let redacted = text
  for (const value of secretValues({ ...process.env, ...(env ?? {}) })) {
    redacted = redacted.replaceAll(value, '***')
  }
  return redacted
}
