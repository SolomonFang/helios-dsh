/** Minimal glob matcher: supports **, * and ?, case-insensitive, POSIX paths. */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replaceAll('\\', '/')
  let source = '^'
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index] ?? ''
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        if (normalized[index + 2] === '/') {
          source += '(?:.*/)?'
          index += 2
        } else {
          source += '.*'
          index += 1
        }
      } else {
        source += '[^/]*'
      }
      continue
    }
    if (char === '?') { source += '[^/]'; continue }
    source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(source + '$', 'i')
}

export function matchesAny(path: string, patterns: string[]): boolean {
  const normalized = path.replaceAll('\\', '/')
  return patterns.some(pattern => globToRegExp(pattern).test(normalized))
}
