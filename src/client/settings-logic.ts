export function invalidRepositoryRoots(value: string): string[] {
  const roots = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  return [...new Set(roots.filter(root => !(
    root.startsWith('/')
    || root.startsWith('~/')
    || root.startsWith('\\\\')
    || /^[A-Za-z]:[\\/]/.test(root)
  )))]
}

export interface SettingsDraftBaseline {
  prompts: Record<string, string>
  repositoryRoots: string
}

export function settingsDraftScope(location: Pick<Location, 'pathname' | 'search'>): string {
  return `${location.pathname}${location.search}`
}

export function settingsDraftKey(scope: string): string {
  return `helios-settings-draft-v2:${scope}`
}

export function sameSettingsDraftBaseline(left: SettingsDraftBaseline, right: SettingsDraftBaseline): boolean {
  const promptIds = new Set([...Object.keys(left.prompts), ...Object.keys(right.prompts)])
  return left.repositoryRoots === right.repositoryRoots
    && [...promptIds].every(id => (left.prompts[id] ?? '') === (right.prompts[id] ?? ''))
}
