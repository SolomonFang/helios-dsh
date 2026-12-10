import { createContext, useCallback, useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { ChangeFile, RunSnapshot } from '../domain.js'
import { DiffBody } from './diff-drawer.js'
import type { HeliosTranslate } from './copy.js'
import { HELIOS_LOCALE } from './locales/index.js'

const kind = 'helios-diff'
const prefix = `dsh-resource://${kind}/`
const id = 'helios-dsh/diff'
export type OpenDiff = (run: RunSnapshot, sourcePath: string, file: ChangeFile) => boolean
export const SidebarDiff = createContext<OpenDiff>(() => false)
export const AfterSidebarOpen = createContext<() => void>(() => {})

export function diffAddress(run: RunSnapshot, sourcePath: string, path: string) {
  const revision = run.repositoryTargets.find(target => target.sourcePath === sourcePath)?.deliveryHead ?? run.changes?.capturedAt ?? run.updatedAt
  return prefix + [run.sessionId, run.id, sourcePath, revision, path].map(encodeURIComponent).join('/')
}

export function parseDiffAddress(address: string) {
  if (!address.startsWith(prefix)) return
  try {
    const parts = address.slice(prefix.length).split('/').map(decodeURIComponent)
    const [session, run, source, revision, path] = parts
    if (parts.length === 5 && session && run && source && revision && path) return { session, run, source, revision, path }
  } catch { /* Invalid externally supplied URI. */ }
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightResourceParamsMap { 'helios-diff': { file: ChangeFile } }
}

type Inspect = (session: string, run: string) => Promise<RunSnapshot>
type Load = (session: string, run: string, source: string, path: string) => Promise<string>

function SidebarBody({ address, seed, inspect, load, t }: { address: string; seed?: ChangeFile | undefined; inspect: Inspect; load: Load; t: HeliosTranslate }) {
  const resource = parseDiffAddress(address)
  const [restored, setRestored] = useState<ChangeFile | null>()
  useEffect(() => {
    const key = parseDiffAddress(address)
    if (seed || !key) return
    let active = true
    void inspect(key.session, key.run).then(snapshot => {
      const file = diffAddress(snapshot, key.source, key.path) === address && snapshot.changes?.sets.find(set => set.sourcePath === key.source)?.files.find(item => item.path === key.path)
      if (active) setRestored(file || null)
    }, () => { if (active) setRestored(null) })
    return () => { active = false }
  }, [address, inspect, seed])
  const history = useCallback((source: string, path: string) => load(resource!.session, resource!.run, source, path), [load, resource?.session, resource?.run])
  const file = seed ?? restored
  if (!resource || !file) return <p role="status">{t(resource && restored === undefined ? 'card.diff.loading' : 'card.diff.unavailable')}</p>
  return <section className="helios-themed helios-diff-pane"><header className="helios-diff-header"><div><h2>{t('card.diff.title', { path: file.path })}</h2><small>{resource.source} · {resource.revision}</small></div></header><DiffBody file={file} sourcePath={resource.source} getHistoricalDiff={history} t={t} /></section>
}

export function registerSidebarDiff(ctx: Context, inspect: Inspect, load: Load): OpenDiff {
  let open: OpenDiff | undefined
  ctx.inject(['sidebarRightTabs', 'sidebarRight'], scope => {
    scope.slots.inject('sidebar.right.pane.tab', () => {
      const removeType = scope.sidebarRightTabs.register({ id, kind, patterns: [`${prefix}**`], canOpen: address => !!parseDiffAddress(address), title: address => parseDiffAddress(address)?.path ?? 'Helios' })
      const removeBody = scope.slots.register({ name: 'sidebar.right.pane.tab', key: id, locale: HELIOS_LOCALE }, props => {
        const { tab } = props.useTabInfo()
        const { address, params } = tab.navigation
        return <SidebarBody key={address} address={address} seed={params && 'file' in params ? params.file : undefined} inspect={inspect} load={load} t={props.t} />
      })
      open = (run, source, file) => {
          scope.sidebarRight.openResource(diffAddress(run, source, file.path), { kind, destination: 'sidebar', params: { file } })
          return true
        }
      return () => { open = undefined; removeBody(); removeType() }
    })
  })
  return (...args) => {
    try { return open?.(...args) ?? false } catch { return false }
  }
}
