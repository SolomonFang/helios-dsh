import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { WorkspaceBranchesState } from '../start-check-schema.js'
import type { HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'

export type { WorkspaceBranchesState } from '../start-check-schema.js'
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
  t: HeliosTranslate
}

const roles: readonly StartRole[] = ['frontend', 'backend', 'fullstack']

function inputStatus(state: SessionStartOptionsState | undefined, check: WorkspaceBranchesState | undefined,
  baseline: WorkspaceBranchesState['baseline']) {
  if (!check) return 'unavailable'
  if (check.configuration === 'invalid') return 'configError'
  if (!check.repository) return 'noRepo'
  if (state?.baseBranch && baseline !== 'verified') return baseline
  if (!check.branches.length && !state?.baseBranch) return 'empty'
  if (!state?.role && !state?.defaultRole) return 'chooseRole'
  if (!state.baseBranch) return 'chooseBranch'
  if (check.configuration === 'review') return 'reviewConfig'
  if (check.isolation === 'off') return 'direct'
  if (check.isolation === 'optional') return 'optional'
  return 'verified'
}

export function HeliosSessionInputs(props: SessionInputsProps) {
  const { useSessions, sessionId } = props
  const preset = useSessions?.(sessions => sessions.byId[sessionId]?.projectionValues?.agentPreset)
  // A late load or write must never populate the next conversation's controls.
  return sessionId && preset === 'helios' ? <StartTools key={sessionId} {...props} /> : null
}

function StartTools({ sessionId, load, save, branches, t }: SessionInputsProps) {
  const [state, setState] = useState<SessionStartOptionsState>()
  const [check, setCheck] = useState<WorkspaceBranchesState>()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const busy = saving || loading
  const refresh = () => {
    setLoading(true)
    setCheck(undefined)
    setRevision(value => value + 1)
  }

  useEffect(() => {
    let alive = true
    setLoading(true)
    setCheck(undefined)
    void Promise.allSettled([load(sessionId), branches(sessionId)]).then(([settings, workspace]) => {
      if (!alive) return
      setState(settings.status === 'fulfilled' ? settings.value : undefined)
      setError(settings.status === 'rejected' ? t('startInputs.loadOrSaveFailed', { message: String(settings.reason) }) : '')
      setCheck(workspace.status === 'fulfilled' ? workspace.value : undefined)
      setLoading(false)
    })
    return () => { alive = false }
  }, [load, branches, sessionId, revision, t])

  async function update(patch: SessionStartOptionsPatch) {
    if (busy || error) return
    setSaving(true)
    try {
      const value = await save(sessionId, patch)
      setState(value)
      if (patch.baseBranch !== undefined || value.baseBranch !== check?.checkedBranch) refresh()
    } catch (cause) {
      // A lost acknowledgement is not evidence the write failed. Re-read, don't replay.
      setCheck(undefined)
      setError(t('startInputs.loadOrSaveFailed', { message: String(cause) }))
    } finally { setSaving(false) }
  }

  useLayoutEffect(() => {
    if (!open) return
    const node = dialog.current!
    const origin = trigger.current
    node.showModal()
    node.querySelector('button')?.focus()
    return () => {
      node.close()
      if (origin?.isConnected) origin.focus({ preventScroll: true })
    }
  }, [open])

  const branch = state?.baseBranch
  const diagnostics = check?.diagnostics
  const baseline = check?.checkedBranch === branch && check?.repository ? check.baseline : 'unknown'
  const options = [...new Set([...(check?.branches ?? []), ...(branch ? [branch] : [])])]
  const status = saving ? 'saving' : loading ? 'checking' : error ? 'retry' : inputStatus(state, check, baseline)
  const label = t(`startInputs.${status}`)
  const disabled = !state || busy || !!error
  const roleLabel = state?.defaultRole ? t('startInputs.roleDefault', { role: t(`card.role.${state.defaultRole}`) }) : t('startInputs.roleUnset')
  return <div className="helios-themed helios-start-tools" role="group" aria-label={t('startInputs.aria')}>
    <label className="helios-start-chip" title={t('startInputs.roleAria')}>
      <Icon name="user" size={16} className="helios-start-icon" />
      <select className="helios-start-select" aria-label={t('startInputs.roleAria')} value={state?.role ?? ''} disabled={disabled}
        onChange={event => void update({ role: event.currentTarget.value as StartRole || null })}>
        <option value="">{roleLabel}</option>
        {roles.map(value => <option key={value} value={value}>{t(`card.role.${value}`)}</option>)}
      </select>
      <Icon name="chevron" size={12} className="helios-start-chevron" />
    </label>
    <label className="helios-start-chip" title={branch || t('startInputs.branchAria')}>
      <Icon name="branch" size={16} className="helios-start-icon" />
      <select className="helios-start-select" aria-label={t('startInputs.branchAria')} value={branch ?? ''} disabled={disabled || !options.length}
        onChange={event => void update({ baseBranch: event.currentTarget.value || null })}>
        <option value="">{t('startInputs.branchUnset')}</option>
        {options.map(name => <option key={name} value={name} disabled={branch === name && baseline === 'missing'}>
          {name}{branch === name && baseline !== 'verified' ? ` · ${t(`startInputs.${baseline}`)}` : name === check?.currentBranch ? ` · ${t('startInputs.currentBranch')}` : ''}
        </option>)}
      </select>
      <Icon name="chevron" size={12} className="helios-start-chevron" />
    </label>
    <button type="button" className="helios-start-check" aria-haspopup="dialog" ref={trigger}
      title={t('startInputs.guide')} aria-label={`${t('startInputs.guide')} · ${label}`} data-warning={!busy && status !== 'verified'}
      onClick={() => { if (!busy) refresh(); setOpen(true) }}>
      <Icon name={busy ? 'refresh' : status === 'verified' ? 'check' : 'alert'} size={14} />
      <span role="status">{label}</span>
      <Icon name="chevron" size={12} />
    </button>
    {error && !open && <span className="helios-start-error" role="alert" title={error}>{error}</span>}
    {open && <dialog ref={dialog} className="helios-start-guide" aria-labelledby={title}
      onCancel={event => { event.preventDefault(); setOpen(false) }}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Escape') { event.preventDefault(); setOpen(false) }
      }}>
      <header><h2 id={title}>{t('startInputs.guide')}</h2>
        <button type="button" className="helios-link-button" aria-label={t('startInputs.close')} onClick={() => setOpen(false)}><Icon name="x" size={18} /></button>
      </header>
      <p role={error ? 'alert' : 'status'}>{error || label}</p>
      {busy ? <progress aria-label={label} /> : <>
        {!check && <p>{t('startInputs.readHint')}</p>}
        {check && <dl>
          <dt>{t('startInputs.project')}</dt><dd>{check.workspace}<br />{t(`startInputs.config.${check.configuration}`)}</dd>
          <dt>{t('startInputs.repo')}</dt><dd>{check.repository ?? t('startInputs.repoHint')}</dd>
          <dt>{t('startInputs.role')}</dt><dd>{!state ? t('startInputs.unknown') : state.role ? t(`card.role.${state.role}`) : state.defaultRole ? roleLabel : t('startInputs.roleHint')}</dd>
          <dt>{t('startInputs.branch')}</dt><dd>{branch && <><strong>{branch}</strong><br /></>}
            {!state ? t('startInputs.unknown') : branch ? t(`startInputs.tip.${baseline}`) : check.repository && !options.length ? t('startInputs.emptyHint') : t('startInputs.branchHint')}
            {check.currentBranch && <div>{t('startInputs.currentBranch')} · {check.currentBranch}</div>}
            {check.truncated && <div>{t('startInputs.limit')}</div>}
          </dd>
          <dt>{t('startInputs.isolation')}</dt><dd>{t(`startInputs.mode.${check.isolation}`)}</dd>
        </dl>}
        {diagnostics && <section className="helios-start-diagnostics" aria-label={t('startInputs.diagnostics.title')}>
          <h3>{t('startInputs.diagnostics.title')}</h3>
          <dl>
            <dt>{t('startInputs.diagnostics.node')}</dt><dd>{diagnostics.node}</dd>
            <dt>{t('startInputs.diagnostics.dsh')}</dt><dd>{t('startInputs.diagnostics.dshReady')}</dd>
            {diagnostics.integrations.map(item => <div key={item.id} className="helios-start-diagnostic-row">
              <dt>{t(`startInputs.diagnostics.integration.${item.id}`)}</dt><dd>{t(`startInputs.diagnostics.state.${item.state}`)}</dd>
            </div>)}
            <dt>{t('startInputs.diagnostics.sandbox')}</dt><dd>{t('startInputs.diagnostics.sandboxUnverified')}</dd>
          </dl>
          {diagnostics.untrustedCount > 0 && <p role="status">{t('startInputs.diagnostics.untrusted', { count: diagnostics.untrustedCount })}</p>}
          <p>{t('startInputs.diagnostics.note')}</p>
        </section>}
      </>}
      <p>{t('startInputs.scope')}</p>
      <strong>{t('startInputs.exampleTitle')}</strong>
      <blockquote>{t('startInputs.example')}</blockquote>
      <p>{t('startInputs.next')}</p>
      <footer>
        <button type="button" disabled={busy} className="helios-link-button" onClick={refresh}>{t('startInputs.refreshBranches')}</button>
        <button type="button" className="helios-link-button" onClick={() => setOpen(false)}>{t('startInputs.back')}</button>
      </footer>
    </dialog>}
  </div>
}
