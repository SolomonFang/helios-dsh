import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react'
import type { DeliveryMode } from '../domain.js'
import { modeLabel, type HeliosTranslate } from './copy.js'

const deliveryModes = ['fast', 'standard', 'strict'] as const

/** The session-scoped choice returned by the Host; `null` means follow the global default. */
export interface SessionDeliveryModeState {
  selected: DeliveryMode | null
  defaultMode: DeliveryMode
}

export interface HeliosSessionModeInjected {
  load: (sessionId: string) => Promise<SessionDeliveryModeState>
  save: (sessionId: string, mode: DeliveryMode | null) => Promise<SessionDeliveryModeState>
  subscribeDefaultMode: (listener: () => void) => () => void
  readDefaultMode: () => DeliveryMode | undefined
}

interface SessionListSnapshotView {
  readonly byId: Readonly<Record<string, {
    readonly projectionValues?: {
      readonly agentPreset?: string | null
      readonly sessionListMetadata?: { readonly blank?: boolean } | undefined
    } | undefined
  } | undefined>>
}

interface SessionRetainInfoView {
  readonly retainedBy?: { readonly mainView?: number } | undefined
}

type SelectorHook<Snapshot> = <Selected>(selector: (snapshot: Snapshot) => Selected) => Selected

export type HeliosSessionModeProps = HeliosSessionModeInjected & {
  sessionId: string
  useSessions: SelectorHook<SessionListSnapshotView>
  useSessionRetainInfo: SelectorHook<SessionRetainInfoView | undefined>
  t: HeliosTranslate
}

type ModeSnapshot =
  | { status: 'loading' }
  | ({ status: 'ready' } & SessionDeliveryModeState)
  | { status: 'error'; message: string }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Per-session delivery mode selector. It only appears on the New Session row
 * before the first turn while the blank session uses the Helios
 * development-chain preset; started sessions keep using their stored choice.
 */
export function HeliosSessionMode({
  sessionId, useSessions, useSessionRetainInfo, load, save, subscribeDefaultMode, readDefaultMode, t,
}: HeliosSessionModeProps) {
  const preset = useSessions(sessions => sessions.byId[sessionId]?.projectionValues?.agentPreset)
  const blank = useSessions(sessions => sessions.byId[sessionId]?.projectionValues?.sessionListMetadata?.blank === true)
  const main = useSessionRetainInfo(info => (info?.retainedBy?.mainView ?? 0) > 0)
  const configuredDefaultMode = useSyncExternalStore(subscribeDefaultMode, readDefaultMode, readDefaultMode)
  const visible = main && preset === 'helios' && blank
  const [snapshot, setSnapshot] = useState<ModeSnapshot>({ status: 'loading' })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const requestVersion = useRef(0)

  useEffect(() => {
    const version = ++requestVersion.current
    if (!visible) return
    let alive = true
    setSnapshot({ status: 'loading' })
    setSaving(false)
    setSaveError(null)
    void load(sessionId).then(
      (next) => { if (alive && requestVersion.current === version) setSnapshot({ status: 'ready', ...next }) },
      (error: unknown) => {
        if (alive && requestVersion.current === version) setSnapshot({ status: 'error', message: errorMessage(error) })
      },
    )
    return () => { alive = false }
  }, [load, reloadToken, sessionId, visible])

  if (!visible) return null
  if (snapshot.status === 'loading') return null
  if (snapshot.status === 'error') {
    return (
      <span className="helios-session-mode" title={snapshot.message}>
        <span className="helios-session-mode-error" role="alert">{t('sessionMode.loadFailed')}</span>
        <button
          type="button"
          className="helios-session-mode-retry"
          title={snapshot.message}
          onClick={() => setReloadToken(token => token + 1)}
        >
          {t('sessionMode.retry')}
        </button>
      </span>
    )
  }

  const defaultMode = configuredDefaultMode ?? snapshot.defaultMode
  const hint = snapshot.selected === null
    ? t('sessionMode.hintDefault', { mode: modeLabel(t, defaultMode) })
    : t('sessionMode.hintSelected', {
        mode: modeLabel(t, snapshot.selected),
        defaultMode: modeLabel(t, defaultMode),
      })
  const change = (event: ChangeEvent<HTMLSelectElement>): void => {
    if (saving || snapshot.status !== 'ready') return
    const next = event.currentTarget.value === '' ? null : event.currentTarget.value as DeliveryMode
    if (next === snapshot.selected) return
    const version = requestVersion.current
    setSaving(true)
    setSaveError(null)
    void save(sessionId, next).then(
      (updated) => { if (requestVersion.current === version) setSnapshot({ status: 'ready', ...updated }) },
      (error: unknown) => { if (requestVersion.current === version) setSaveError(errorMessage(error)) },
    ).finally(() => { if (requestVersion.current === version) setSaving(false) })
  }

  return (
    <span
      className="helios-session-mode"
      title={saveError ?? hint}
      data-source={snapshot.selected === null ? 'default' : 'session'}
      data-saving={saving ? 'true' : undefined}
    >
      <label className="helios-session-mode-field">
        <span className="helios-session-mode-label">{t('sessionMode.label')}</span>
        <span className="helios-session-mode-control">
          <select
            className="helios-session-mode-select"
            aria-label={t('sessionMode.aria')}
            aria-busy={saving}
            value={snapshot.selected ?? ''}
            disabled={saving}
            onChange={change}
          >
            <option value="">{t('sessionMode.followDefault', { mode: modeLabel(t, defaultMode) })}</option>
            {deliveryModes.map(id => <option key={id} value={id}>{modeLabel(t, id)}</option>)}
          </select>
          <svg className="helios-session-mode-chevron" viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
            <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </label>
      {saveError ? <span className="helios-session-mode-error" role="alert">{t('sessionMode.saveFailed')}</span> : null}
    </span>
  )
}
