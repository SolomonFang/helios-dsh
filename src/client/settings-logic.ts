export function invalidRepositoryRoots(value: string): string[] {
  const roots = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  return [...new Set(roots.filter(root => !(
    root.startsWith('/')
    || root.startsWith('~/')
    || root.startsWith('\\\\')
    || /^[A-Za-z]:[\\/]/.test(root)
  )))]
}
