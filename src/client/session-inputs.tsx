import { useCallback, useEffect, useRef, useState } from 'react'
import type { HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'

export type StartRole = 'frontend' | 'backend' | 'fullstack'

export interface SessionStartOptionsState {
  role: StartRole | null
  baseBranch: string | null
  defaultRole: StartRole | null
}

export interface SessionStartOptionsPatch {
  role?: StartRole | null
  baseBranch?: string | null
}

export interface WorkspaceBranchesState {
  currentBranch: string | null
  branches: string[]
}

interface SessionListSnapshotView {
  readonly byId: Readonly<Record<string, {
    readonly projectionValues?: { readonly agentPreset?: string | null } | undefined
  } | undefined>>
}

type SelectorHook<Snapshot> = <Selected>(selector: (snapshot: Snapshot) => Selected) => Selected

export interface SessionInputsProps {
  sessionId: string
  useSessions?: SelectorHook<SessionListSnapshotView>
  load: (sessionId: string) => Promise<SessionStartOptionsState>
  save: (sessionId: string, patch: SessionStartOptionsPatch) => Promise<SessionStartOptionsState>
  branches: (sessionId: string) => Promise<WorkspaceBranchesState>
  attentionCount: (sessionId: string) => Promise<number>
  t: HeliosTranslate
}

const roles: readonly StartRole[] = ['frontend', 'backend', 'fullstack']

function roleText(t: HeliosTranslate, role: StartRole): string {
  return t(`card.role.${role}`)
}

export function HeliosSessionInputs({ sessionId, useSessions, load, save, branches, attentionCount, t }: SessionInputsProps) {
  const preset = useSessions
    ? useSessions(sessions => sessions.byId[sessionId]?.projectionValues?.agentPreset)
    : undefined
  const visible = Boolean(sessionId) && preset === 'helios'
  const [state, setState] = useState<SessionStartOptionsState | null>(null)
  const [branchData, setBranchData] = useState<WorkspaceBranchesState>({ currentBranch: null, branches: [] })
  const [branchesLoading, setBranchesLoading] = useState(false)
  const [branchToken, setBranchToken] = useState(0)
  const [loadToken, setLoadToken] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [attention, setAttention] = useState(0)
  const requestVersion = useRef(0)

  useEffect(() => {
    const version = ++requestVersion.current
    if (!visible) return
    let alive = true
    setError('')
    void load(sessionId).then(
      value => { if (alive && requestVersion.current === version) setState(value) },
      cause => { if (alive && requestVersion.current === version) setError(cause instanceof Error ? cause.message : String(cause)) },
    )
    return () => { alive = false }
  }, [load, loadToken, sessionId, visible])

  useEffect(() => {
    if (!visible) return
    let alive = true
    setBranchesLoading(true)
    void branches(sessionId).then(
      value => { if (alive) setBranchData(value) },
      () => {},
    ).finally(() => { if (alive) setBranchesLoading(false) })
    return () => { alive = false }
  }, [branchToken, branches, sessionId, visible])

  useEffect(() => {
    if (!visible) return
    let disposed = false
    let inFlight = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      if (disposed || inFlight) return
      if (typeof document !== 'undefined' && document.hidden && (typeof Notification === 'undefined' || Notification.permission !== 'granted')) return
      inFlight = true
      try {
        const count = await attentionCount(sessionId)
        if (!disposed) setAttention(count)
      } catch {
        // Attention count is advisory; the run center remains authoritative.
      } finally {
        inFlight = false
      }
    }
    const schedule = () => {
      if (disposed) return
      timer = setTimeout(() => { void poll().finally(schedule) }, 5000)
    }
    void poll().finally(schedule)
    return () => { disposed = true; if (timer) clearTimeout(timer) }
  }, [attentionCount, sessionId, visible])

  const update = useCallback((patch: SessionStartOptionsPatch) => {
    if (saving) return
    setSaving(true)
    setError('')
    void save(sessionId, patch).then(
      value => setState(value),
      cause => setError(cause instanceof Error ? cause.message : String(cause)),
    ).finally(() => setSaving(false))
  }, [save, saving, sessionId])

  if (!visible) return null

  const options = [...new Set([
    ...(branchData.currentBranch ? [branchData.currentBranch] : []),
    ...branchData.branches,
    ...(state?.baseBranch ? [state.baseBranch] : []),
  ])]

  return (
    <div className="helios-themed helios-start-bar" aria-label={t('startInputs.aria')} aria-busy={saving}>
      <div className="helios-start-group">
        <label className="helios-start-chip" title={t('startInputs.roleAria')}>
          <Icon name="user" size={13} className="helios-start-icon" />
          <span className="helios-start-label">{t('startInputs.role')}</span>
          <select
            className="helios-start-select"
            aria-label={t('startInputs.roleAria')}
            value={state?.role ?? ''}
            disabled={!state || saving}
            onChange={event => update({ role: event.currentTarget.value === '' ? null : event.currentTarget.value as StartRole })}
          >
            <option value="">
              {state?.defaultRole ? t('startInputs.roleDefault', { role: roleText(t, state.defaultRole) }) : t('startInputs.roleUnset')}
            </option>
            {roles.map(role => <option key={role} value={role}>{roleText(t, role)}</option>)}
          </select>
          <Icon name="chevron" size={12} className="helios-start-chevron" />
        </label>

        <div className="helios-start-branch-group">
          <label className="helios-start-chip" title={t('startInputs.branchAria')}>
            <Icon name="branch" size={14} className="helios-start-icon" />
            <span className="helios-start-label">{t('startInputs.branch')}</span>
            <select
              className="helios-start-select"
              aria-label={t('startInputs.branchAria')}
              value={state?.baseBranch ?? ''}
              disabled={!state || saving}
              onChange={event => update({ baseBranch: event.currentTarget.value || null })}
            >
              <option value="">{t('startInputs.branchUnset')}</option>
              {options.map(branch => (
                <option key={branch} value={branch}>
                  {branch}{branch === branchData.currentBranch ? ` · ${t('startInputs.currentBranch')}` : ''}
                </option>
              ))}
            </select>
            <Icon name="chevron" size={12} className="helios-start-chevron" />
          </label>

          <button
            type="button"
            className="helios-start-refresh"
            aria-label={t('startInputs.refreshBranches')}
            title={t('startInputs.refreshBranches')}
            data-loading={branchesLoading ? 'true' : undefined}
            disabled={saving || branchesLoading}
            onClick={() => setBranchToken(token => token + 1)}
          >
            <Icon name="refresh" size={14} />
          </button>
        </div>
      </div>

      {attention > 0 ? (
        <span className="helios-start-attention" role="status" title={t('startInputs.attentionHint')}>
          <Icon name="bell" size={12} />
          {t('startInputs.attention', { count: attention })}
        </span>
      ) : null}
      {saving ? <span className="helios-start-status" role="status">{t('startInputs.saving')}</span> : null}
      {error ? (
        <span className="helios-start-error" role="alert">
          {t('startInputs.loadOrSaveFailed', { message: error })}
          {!state ? (
            <button
              type="button"
              className="helios-start-retry"
              onClick={() => { setLoadToken(token => token + 1); setBranchToken(token => token + 1) }}
            >{t('startInputs.retry')}</button>
          ) : null}
        </span>
      ) : null}
    </div>
  )
}
