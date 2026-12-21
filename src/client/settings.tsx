import { useEffect, useId, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { DeliveryMode } from '../domain.js'
import { modeLabel, type HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import { ProjectRegistryEditor } from './project-registry.js'
import { theme, tone } from './theme.js'
import { invalidRepositoryRoots, sameSettingsDraftBaseline, settingsDraftKey, settingsDraftScope, settingsGuideState, type SettingsDraftBaseline } from './settings-logic.js'

export interface HeliosSettingsValue {
  autoDispatch: boolean
  defaultMode: DeliveryMode
  worktreeIsolation: boolean
  requireWorktreeIsolation: boolean
  maxConcurrentRuns: number
  language: 'auto' | 'zh' | 'en'
  repositoryRoots: string
  projectRegistry: string
  requirementsPrompt: string
  designPrompt: string
  developmentPrompt: string
  reviewPrompt: string
  testingPrompt: string
  conflictFixPrompt: string
  requirementsEnabled: boolean | null | undefined
  designEnabled: boolean | null | undefined
  developmentEnabled: boolean | null | undefined
  reviewEnabled: boolean | null | undefined
  testingEnabled: boolean | null | undefined
}

const agents = ['requirements', 'design', 'development', 'review', 'testing'] as const

/** Roles with editable prompts; conflict fix is not a workflow stage. */
const promptAgents = [...agents, 'conflict-fix'] as const
type PromptAgent = typeof promptAgents[number]

const promptField = (id: PromptAgent) => id === 'conflict-fix' ? 'conflictFixPrompt' : `${id}Prompt` as const

const deliveryModes = ['fast', 'standard', 'strict'] as const

const settingsTabs = ['guide', 'workflow', 'repositories', 'agents'] as const
type SettingsTab = typeof settingsTabs[number]

const panelStyle: CSSProperties = {
  border: `1px solid ${theme.settingsBorder}`,
  borderRadius: theme.radiusLarge,
  padding: '14px 16px',
  background: theme.settingsCard,
  color: theme.primary,
}

interface Notice {
  text: string
  error: boolean
  tab: SettingsTab | 'hero'
}

interface SettingsDraft extends SettingsDraftBaseline {
  scope: string
  baseline: SettingsDraftBaseline
  promptsDirty: boolean
  repositoryRootsDirty: boolean
}

function readSettingsDraft(key: string, scope: string): SettingsDraft | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key) ?? 'null') as Partial<SettingsDraft> | null
    if (!value || typeof value !== 'object' || value.scope !== scope) return undefined
    if (!value.prompts || typeof value.prompts !== 'object' || typeof value.repositoryRoots !== 'string') return undefined
    if (!value.baseline?.prompts || typeof value.baseline.prompts !== 'object' || typeof value.baseline.repositoryRoots !== 'string') return undefined
    return {
      scope,
      baseline: value.baseline,
      prompts: value.prompts,
      promptsDirty: value.promptsDirty === true,
      repositoryRoots: value.repositoryRoots,
      repositoryRootsDirty: value.repositoryRootsDirty === true,
    }
  } catch {
    return undefined
  }
}

function promptValues(value: HeliosSettingsValue): Record<string, string> {
  return Object.fromEntries(promptAgents.map(id => [id, id === 'conflict-fix' ? value.conflictFixPrompt ?? '' : value[`${id}Prompt`] ?? '']))
}

export function HeliosSettings({ form, t, pickDirectory }: { form: ConfigForm<HeliosSettingsValue>; t: HeliosTranslate; pickDirectory?: (() => Promise<string | null>) | undefined }) {
  const snapshot = useSyncExternalStore(listener => form.subscribe(listener), () => form.getSnapshot(), () => form.getSnapshot())
  const [scope] = useState(() => settingsDraftScope(typeof window === 'undefined' ? { pathname: '', search: '' } : window.location))
  const [draftKey] = useState(() => settingsDraftKey(scope))
  const [initialDraft] = useState(() => readSettingsDraft(draftKey, scope))
  const [staleDraft, setStaleDraft] = useState<SettingsDraft | undefined>()
  const [baseline, setBaseline] = useState<SettingsDraftBaseline>(() => initialDraft?.baseline ?? { prompts: {}, repositoryRoots: '' })
  const [draftValidated, setDraftValidated] = useState(!initialDraft)
  const [prompts, setPrompts] = useState<Record<string, string>>(initialDraft?.prompts ?? {})
  const [promptsDirty, setPromptsDirty] = useState(initialDraft?.promptsDirty ?? false)
  const [savingPrompts, setSavingPrompts] = useState(false)
  const [discardedPrompts, setDiscardedPrompts] = useState<{ values: Record<string, string>; baseline: Record<string, string> } | undefined>()
  const [repositoryRoots, setRepositoryRoots] = useState(initialDraft?.repositoryRoots ?? '')
  const [repositoryRootsDirty, setRepositoryRootsDirty] = useState(initialDraft?.repositoryRootsDirty ?? false)
  const [savingRepositoryRoots, setSavingRepositoryRoots] = useState(false)
  const [savingFields, setSavingFields] = useState<Set<string>>(() => new Set())
  const [notice, setNotice] = useState<Notice>({ text: '', error: false, tab: 'hero' })
  const [tab, setTab] = useState<SettingsTab>(() => initialDraft?.promptsDirty ? 'agents' : initialDraft?.repositoryRootsDirty ? 'repositories' : 'guide')
  const tabIdPrefix = useId()
  const modeGroupName = `${tabIdPrefix}-delivery-mode`

  useEffect(() => {
    if (!snapshot.value || draftValidated) return
    const current = { prompts: promptValues(snapshot.value), repositoryRoots: snapshot.value.repositoryRoots ?? '' }
    if (initialDraft && sameSettingsDraftBaseline(initialDraft.baseline, current)) {
      setNotice({ text: t('settings.notice.draftRestored'), error: false, tab: initialDraft.promptsDirty ? 'agents' : 'repositories' })
    } else {
      setBaseline(current)
      setPrompts(current.prompts)
      setPromptsDirty(false)
      setRepositoryRoots(current.repositoryRoots)
      setRepositoryRootsDirty(false)
      if (initialDraft) {
        setStaleDraft(initialDraft)
        setNotice({ text: t('settings.notice.draftNotRestored'), error: true, tab: initialDraft.promptsDirty ? 'agents' : 'repositories' })
      }
    }
    setDraftValidated(true)
  }, [draftValidated, initialDraft, snapshot.value, t])

  useEffect(() => {
    if (!draftValidated || staleDraft) return
    try {
      if (!promptsDirty && !repositoryRootsDirty) {
        window.sessionStorage.removeItem(draftKey)
        return
      }
      const draft: SettingsDraft = { scope, baseline, prompts, promptsDirty, repositoryRoots, repositoryRootsDirty }
      window.sessionStorage.setItem(draftKey, JSON.stringify(draft))
    } catch {}
  }, [baseline, draftKey, draftValidated, prompts, promptsDirty, repositoryRoots, repositoryRootsDirty, scope, staleDraft])

  useEffect(() => {
    if (!promptsDirty && !repositoryRootsDirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [promptsDirty, repositoryRootsDirty])

  useEffect(() => {
    if (!snapshot.value || !draftValidated || promptsDirty) return
    const values = promptValues(snapshot.value)
    setPrompts(values)
    setBaseline(current => ({ ...current, prompts: values }))
  }, [snapshot.value, draftValidated, promptsDirty])

  useEffect(() => {
    if (!snapshot.value || !draftValidated || repositoryRootsDirty) return
    const value = snapshot.value.repositoryRoots ?? ''
    setRepositoryRoots(value)
    setBaseline(current => ({ ...current, repositoryRoots: value }))
  }, [snapshot.value, draftValidated, repositoryRootsDirty])

  if (snapshot.status === 'loading') return <p role="status">{t('settings.loading')}</p>
  if (snapshot.status === 'unavailable' || !snapshot.value) return <p role="alert">{t('settings.unavailable')}</p>
  const value = snapshot.value
  const invalidRoots = invalidRepositoryRoots(repositoryRoots)
  const guide = settingsGuideState(value)
  const guideRows = [
    { id: 'quality', icon: 'check', title: t('settings.guide.quality.title'), description: t(`settings.guide.quality.${guide.quality}`), state: guide.quality, target: 'workflow' },
    { id: 'repositories', icon: 'file', title: t('settings.guide.repositories.title'), description: t('settings.guide.repositories.description'), state: 'ready', target: 'repositories' },
    { id: 'integrations', icon: 'sparkles', title: t('settings.guide.integrations.title'), description: t('settings.guide.integrations.description'), state: 'manual', target: undefined },
    { id: 'safety', icon: 'alert', title: t('settings.guide.safety.title'), description: t(`settings.guide.safety.${guide.isolation}`), state: guide.isolation, target: 'workflow' },
  ] as const

  const showNotice = (text: string, error: boolean, targetTab: SettingsTab | 'hero' = tab) => {
    setNotice({ text, error, tab: targetTab })
  }

  const saveField = async (field: string, next: boolean | string | number | null, targetTab: SettingsTab | 'hero' = tab) => {
    if (savingFields.has(field)) return
    setSavingFields(current => new Set(current).add(field))
    setNotice({ text: '', error: false, tab: targetTab })
    try {
      const ok = next === null ? await form.unset(field) : await form.set(field, next)
      showNotice(ok ? t('settings.notice.saved') : t('settings.notice.rejected'), !ok, targetTab)
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error), true, targetTab)
    } finally {
      setSavingFields(current => {
        const nextFields = new Set(current)
        nextFields.delete(field)
        return nextFields
      })
    }
  }

  const savePrompts = async () => {
    if (savingPrompts || !promptsDirty) return
    setSavingPrompts(true)
    setNotice({ text: '', error: false, tab: 'agents' })
    try {
      const operations = promptAgents.filter(id => (prompts[id] ?? '') !== (baseline.prompts[id] ?? '')).map(id => ({
        op: 'set' as const,
        path: [promptField(id)],
        value: prompts[id] ?? '',
      }))
      if (!operations.length) {
        setPromptsDirty(false)
        showNotice(t('settings.notice.noChanges'), false, 'agents')
        return
      }
      const ok = await form.mutate(operations)
      if (ok) setPromptsDirty(false)
      showNotice(ok ? t('settings.notice.promptsSaved') : t('settings.notice.draftKept'), !ok, 'agents')
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error), true, 'agents')
    } finally {
      setSavingPrompts(false)
    }
  }

  const saveRepositoryRoots = async () => {
    if (savingRepositoryRoots || !repositoryRootsDirty) return
    if (invalidRoots.length) {
      showNotice(t('settings.repositories.invalid', { paths: invalidRoots.join(t('card.listSeparator')) }), true, 'repositories')
      return
    }
    setSavingRepositoryRoots(true)
    setNotice({ text: '', error: false, tab: 'repositories' })
    try {
      const ok = await form.set('repositoryRoots', repositoryRoots)
      if (ok) setRepositoryRootsDirty(false)
      showNotice(ok ? t('settings.notice.repositoriesSaved') : t('settings.notice.draftKept'), !ok, 'repositories')
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error), true, 'repositories')
    } finally {
      setSavingRepositoryRoots(false)
    }
  }

  const saveProjectRegistry = async (next: string): Promise<boolean> => {
    return form.set('projectRegistry', next)
  }

  const restoreStaleDraft = () => {
    if (!staleDraft) return
    const targetTab = staleDraft.promptsDirty ? 'agents' : 'repositories'
    setBaseline({ prompts: promptValues(value), repositoryRoots: value.repositoryRoots ?? '' })
    setPrompts(staleDraft.prompts)
    setPromptsDirty(staleDraft.promptsDirty)
    setRepositoryRoots(staleDraft.repositoryRoots)
    setRepositoryRootsDirty(staleDraft.repositoryRootsDirty)
    setStaleDraft(undefined)
    showNotice(t('settings.notice.draftRestored'), false, targetTab)
  }

  const deleteStaleDraft = () => {
    if (!staleDraft) return
    const targetTab = staleDraft.promptsDirty ? 'agents' : 'repositories'
    window.sessionStorage.removeItem(draftKey)
    setStaleDraft(undefined)
    showNotice(t('settings.notice.draftDiscarded'), false, targetTab)
  }

  const discardPrompts = () => {
    const values = promptValues(value)
    setDiscardedPrompts({ values: prompts, baseline: baseline.prompts })
    setPrompts(values)
    setBaseline(current => ({ ...current, prompts: values }))
    setPromptsDirty(false)
    showNotice(t('settings.notice.draftDiscarded'), false, 'agents')
  }

  const undoDiscardPrompts = () => {
    if (!discardedPrompts) return
    setPrompts(discardedPrompts.values)
    setBaseline(current => ({ ...current, prompts: discardedPrompts.baseline }))
    setPromptsDirty(true)
    setDiscardedPrompts(undefined)
    showNotice(t('settings.notice.draftRestored'), false, 'agents')
  }

  const discardRepositoryRoots = () => {
    const roots = value.repositoryRoots ?? ''
    setRepositoryRoots(roots)
    setBaseline(current => ({ ...current, repositoryRoots: roots }))
    setRepositoryRootsDirty(false)
    showNotice(t('settings.notice.draftDiscarded'), false, 'repositories')
  }

  const changeTab = (nextTab: SettingsTab) => {
    setTab(nextTab)
  }

  const warnings = [
    value.designEnabled === false ? t('settings.warning.design') : '',
    value.developmentEnabled === false ? t('settings.warning.development') : '',
    value.reviewEnabled === false ? t('settings.warning.review') : '',
    value.testingEnabled === false ? t('settings.warning.testing') : '',
  ].filter(Boolean)

  const currentNotice = notice.tab === tab || notice.tab === 'hero' ? notice : null
  const agentNotice = notice.tab === 'agents' ? notice : null
  const staleDraftTab = staleDraft?.promptsDirty ? 'agents' : 'repositories'
  const renderStaleDraftNotice = (targetTab: SettingsTab) => {
    if (!staleDraft || staleDraftTab !== targetTab) return null
    return <span role="alert" style={{ flex: 1, minWidth: 240, fontSize: 12, color: theme.error }}>
      {t('settings.notice.draftNotRestored')}
      <span style={{ display: 'inline-flex', gap: 12, marginLeft: 12 }}>
        <button type="button" className="helios-link-button" onClick={restoreStaleDraft}>{t('settings.restoreDraftAnyway')}</button>
        <button type="button" className="helios-link-button" onClick={deleteStaleDraft}>{t('settings.deleteStaleDraft')}</button>
      </span>
    </span>
  }

  return (
    <div className="helios-themed" style={{ display: 'grid', gap: 16, maxWidth: 760, color: theme.primary }}>
      <section className="helios-settings-hero">
        <div className="helios-settings-hero-main" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 230, flex: 1 }}>
            <span className="helios-brand"><Icon name="workflow" size={19} /></span>
            <div>
              <div className="helios-eyebrow">{t('settings.hero.eyebrow')}</div>
              <h2 style={{ margin: '0 0 6px', fontSize: 20, lineHeight: '28px', fontWeight: 650, letterSpacing: '-.02em' }}>{t('settings.hero.title')}</h2>
              <div style={{ maxWidth: 480, fontSize: 13, lineHeight: 1.65, color: theme.secondary }}>{t('settings.hero.description')}</div>
            </div>
          </div>
          <label className="helios-switch">
            <input role="switch" aria-checked={value.autoDispatch} aria-label={t('settings.autoDispatch.label')} type="checkbox" checked={value.autoDispatch} disabled={!snapshot.writable || savingFields.has('autoDispatch')} onChange={event => void saveField('autoDispatch', event.currentTarget.checked, 'hero')} />
            <span className="helios-switch-track" />
            <span>{savingFields.has('autoDispatch') ? t('settings.saving') : t('settings.autoDispatch.label')}</span>
          </label>
        </div>
        <div style={{ marginTop: 12, paddingTop: 11, borderTop: `1px solid ${tone(theme.border, 65)}`, fontSize: 11, lineHeight: 1.6, color: theme.tertiary }}>{t('settings.autoDispatch.note')}</div>
        {notice.tab === 'hero' && notice.text ? (
          <p role={notice.error ? 'alert' : 'status'} className="helios-notice" style={{ margin: '12px 0 0', borderColor: tone(notice.error ? theme.error : theme.success, 20), background: tone(notice.error ? theme.error : theme.success, 6), color: notice.error ? theme.error : theme.success, fontSize: 12 }}>
            <Icon name={notice.error ? 'alert' : 'check'} size={15} />{notice.text}
          </p>
        ) : null}
      </section>

      {renderStaleDraftNotice(staleDraftTab)}

      <div
        className="helios-tabs"
        role="tablist"
        aria-label={t('settings.tabs.label')}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const currentIndex = settingsTabs.indexOf(tab)
          const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? settingsTabs.length - 1 : event.key === 'ArrowLeft' ? (currentIndex + settingsTabs.length - 1) % settingsTabs.length : (currentIndex + 1) % settingsTabs.length
          changeTab(settingsTabs[nextIndex] ?? 'workflow')
          const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
          tabs[nextIndex]?.focus()
        }}
      >
        <button className="helios-tab" id={`${tabIdPrefix}-guide-tab`} type="button" role="tab" aria-selected={tab === 'guide'} aria-controls={`${tabIdPrefix}-guide-panel`} tabIndex={tab === 'guide' ? 0 : -1} onClick={() => changeTab('guide')}><span className="helios-button-content"><Icon name="play" size={14} />{t('settings.tabs.guide')}</span></button>
        <button className="helios-tab" id={`${tabIdPrefix}-workflow-tab`} type="button" role="tab" aria-selected={tab === 'workflow'} aria-controls={`${tabIdPrefix}-workflow-panel`} tabIndex={tab === 'workflow' ? 0 : -1} onClick={() => changeTab('workflow')}><span className="helios-button-content"><Icon name="workflow" size={14} />{t('settings.tabs.workflow')}</span></button>
        <button className="helios-tab" id={`${tabIdPrefix}-repositories-tab`} type="button" role="tab" aria-selected={tab === 'repositories'} aria-controls={`${tabIdPrefix}-repositories-panel`} tabIndex={tab === 'repositories' ? 0 : -1} onClick={() => changeTab('repositories')}><span className="helios-button-content"><Icon name="file" size={14} />{t('settings.tabs.repositories')}{repositoryRootsDirty ? t('settings.tabs.unsavedSuffix') : ''}</span></button>
        <button className="helios-tab" id={`${tabIdPrefix}-agents-tab`} type="button" role="tab" aria-selected={tab === 'agents'} aria-controls={`${tabIdPrefix}-agents-panel`} tabIndex={tab === 'agents' ? 0 : -1} onClick={() => changeTab('agents')}><span className="helios-button-content"><Icon name="sparkles" size={14} />{t('settings.tabs.agents')}{promptsDirty ? t('settings.tabs.unsavedSuffix') : ''}</span></button>
      </div>

      {tab !== 'agents' && promptsDirty ? (
        <div role="status" className="helios-notice" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', background: tone(theme.warning, 7), borderColor: tone(theme.warning, 24), color: theme.warning, fontSize: 13 }}>
          <span>{t('settings.dirty.prompts')}</span>
          <button className="helios-link-button" type="button" onClick={() => changeTab('agents')} style={{ color: theme.warning }}>{t('settings.dirty.goSave')}<Icon name="arrow" size={13} /></button>
        </div>
      ) : null}
      {tab !== 'repositories' && repositoryRootsDirty ? (
        <div role="status" className="helios-notice" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', background: tone(theme.warning, 7), borderColor: tone(theme.warning, 24), color: theme.warning, fontSize: 13 }}>
          <span>{t('settings.dirty.repositories')}</span>
          <button className="helios-link-button" type="button" onClick={() => changeTab('repositories')} style={{ color: theme.warning }}>{t('settings.dirty.goSave')}<Icon name="arrow" size={13} /></button>
        </div>
      ) : null}

      {tab === 'guide' ? (
        <section className="helios-tab-panel" id={`${tabIdPrefix}-guide-panel`} role="tabpanel" aria-labelledby={`${tabIdPrefix}-guide-tab`} style={{ display: 'grid', gap: 12 }}>
          <div style={{ padding: '0 2px' }}>
            <h3 style={{ margin: '0 0 5px', fontSize: 15, fontWeight: 650 }}>{t('settings.guide.title')}</h3>
            <p style={{ margin: 0, fontSize: 12, color: theme.tertiary, lineHeight: 1.65 }}>{t('settings.guide.description')}</p>
          </div>
          {guideRows.map(row => {
            const attention = row.state !== 'ready'
            return (
              <section key={row.id} style={{ ...panelStyle, display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                  <span style={{ color: attention ? theme.warning : theme.success, flexShrink: 0, marginTop: 2 }}><Icon name={row.icon} size={17} /></span>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <strong style={{ fontSize: 14 }}>{row.title}</strong>
                    <p style={{ margin: '5px 0 0', color: theme.secondary, fontSize: 12, lineHeight: 1.7 }}>{row.description}</p>
                  </div>
                  <span style={{ flexShrink: 0, borderRadius: 999, padding: '3px 8px', color: attention ? theme.warning : theme.success, background: tone(attention ? theme.warning : theme.success, 8), fontSize: 11 }}>{t(`settings.guide.state.${row.state}`)}</span>
                </div>
                {row.target ? <div><button type="button" className="helios-link-button" onClick={() => changeTab(row.target)}>{t('settings.guide.action')}<Icon name="arrow" size={13} /></button></div> : null}
                {row.id === 'safety' ? <div role="note" style={{ padding: 10, borderRadius: theme.radiusSmall, color: theme.warning, background: tone(theme.warning, 6), fontSize: 11, lineHeight: 1.7 }}>{t('settings.guide.safety.shell')}</div> : null}
              </section>
            )
          })}
        </section>
      ) : tab === 'workflow' ? (
        <section className="helios-tab-panel" id={`${tabIdPrefix}-workflow-panel`} role="tabpanel" aria-labelledby={`${tabIdPrefix}-workflow-tab`} style={{ display: 'grid', gap: 12 }}>
          <div style={{ padding: '0 2px' }}>
            <h3 style={{ margin: '0 0 5px', fontSize: 15, fontWeight: 650 }}>{t('settings.workflow.title')}</h3>
            <p style={{ margin: 0, fontSize: 12, color: theme.tertiary, lineHeight: 1.65 }}>
              {t('settings.workflow.description')}
            </p>
          </div>
          <div className="helios-mode-panel" style={{ ...panelStyle, display: 'grid', gap: 12 }}>
            <div>
              <h4 style={{ margin: '0 0 3px', fontSize: 14, fontWeight: 600 }}>{t('settings.deliveryMode.title')}</h4>
              <div style={{ color: theme.tertiary, fontSize: 11, lineHeight: 1.6 }}>{t('settings.deliveryMode.description')}</div>
            </div>
            <div className="helios-mode-options" role="radiogroup" aria-label={t('settings.deliveryMode.title')}>
              {deliveryModes.map(id => (
                <label key={id} className="helios-mode-option" data-selected={(value.defaultMode ?? 'standard') === id}>
                  <input
                    type="radio"
                    name={modeGroupName}
                    value={id}
                    checked={(value.defaultMode ?? 'standard') === id}
                    disabled={!snapshot.writable || savingFields.has('defaultMode')}
                    onChange={() => void saveField('defaultMode', id)}
                  />
                  <strong>{t('settings.deliveryMode.option', { mode: modeLabel(t, id) })}</strong>
                  <span>{t(`settings.deliveryMode.${id}.description`)}</span>
                </label>
              ))}
            </div>
            {savingFields.has('defaultMode') ? <span role="status" className="helios-icon-label" style={{ justifyContent: 'flex-end', color: theme.tertiary, fontSize: 11 }}><span className="helios-spinner" />{t('settings.deliveryMode.saving')}</span> : null}
          </div>
          <div style={{ ...panelStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <h4 style={{ margin: '0 0 3px', fontSize: 14, fontWeight: 600 }}>{t('settings.worktree.title')}</h4>
              <div style={{ color: theme.tertiary, fontSize: 11, lineHeight: 1.65 }}>{t('settings.worktree.description')}</div>
            </div>
            <label className="helios-switch">
              <input role="switch" aria-checked={value.worktreeIsolation} aria-label={t('settings.worktree.title')} type="checkbox" checked={value.worktreeIsolation} disabled={!snapshot.writable || savingFields.has('worktreeIsolation')} onChange={event => void saveField('worktreeIsolation', event.currentTarget.checked)} />
              <span className="helios-switch-track" />
              <span>{savingFields.has('worktreeIsolation') ? t('settings.saving') : value.worktreeIsolation ? t('settings.worktree.enabled') : t('settings.worktree.disabled')}</span>
            </label>
          </div>
          {value.worktreeIsolation && <div style={{ ...panelStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <h4 style={{ margin: '0 0 3px', fontSize: 14, fontWeight: 600 }}>{t('settings.worktree.requireTitle')}</h4>
              <div style={{ color: theme.tertiary, fontSize: 11, lineHeight: 1.65 }}>{t('settings.worktree.requireDescription')}</div>
            </div>
            <label className="helios-switch">
              <input type="checkbox" role="switch" aria-label={t('settings.worktree.requireTitle')} checked={Boolean(value.requireWorktreeIsolation)} disabled={!snapshot.writable || savingFields.has('requireWorktreeIsolation')} onChange={event => void saveField('requireWorktreeIsolation', event.currentTarget.checked)} />
              <span className="helios-switch-track" />
              <span>{savingFields.has('requireWorktreeIsolation') ? t('settings.saving') : value.requireWorktreeIsolation ? t('settings.worktree.enabled') : t('settings.worktree.disabled')}</span>
            </label>
          </div>}
          <div style={{ ...panelStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <h4 style={{ margin: '0 0 3px', fontSize: 14, fontWeight: 600 }}>{t('settings.concurrency.title')}</h4>
              <div style={{ color: theme.tertiary, fontSize: 11, lineHeight: 1.65 }}>{t('settings.concurrency.description')}</div>
            </div>
            <select aria-label={t('settings.concurrency.selectLabel')} value={value.maxConcurrentRuns ?? 2} disabled={!snapshot.writable || savingFields.has('maxConcurrentRuns')} onChange={event => void saveField('maxConcurrentRuns', Number(event.currentTarget.value))} style={{ minHeight: 38, minWidth: 112, border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusSmall, padding: '7px 10px', background: theme.input, color: theme.primary, font: 'inherit', fontSize: 12 }}>
              {[1, 2, 3, 4, 6, 8].map(count => <option key={count} value={count}>{t('settings.concurrency.option', { count })}</option>)}
            </select>
          </div>
          <div style={{ ...panelStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <h4 style={{ margin: '0 0 3px', fontSize: 14, fontWeight: 600 }}>{t('settings.language.title')}</h4>
              <div style={{ color: theme.tertiary, fontSize: 11, lineHeight: 1.65 }}>{t('settings.language.description')}</div>
            </div>
            <select aria-label={t('settings.language.selectLabel')} value={value.language ?? 'auto'} disabled={!snapshot.writable || savingFields.has('language')} onChange={event => void saveField('language', event.currentTarget.value)} style={{ minHeight: 38, minWidth: 132, border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusSmall, padding: '7px 10px', background: theme.input, color: theme.primary, font: 'inherit', fontSize: 12 }}>
              {(['auto', 'zh', 'en'] as const).map(id => <option key={id} value={id}>{t(`settings.language.option.${id}`)}</option>)}
            </select>
          </div>
          <div className="helios-workflow-list">
            {agents.map((id, index) => {
              const field = `${id}Enabled` as const
              const setting = value[field]
              const saving = savingFields.has(field)
              const label = t(`settings.agents.${id}.label`)
              const description = t(`settings.agents.${id}.description`)
              return (
                <div className="helios-workflow-item" key={id} style={{ ...panelStyle, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', opacity: setting === false ? 0.66 : 1, animationDelay: `${index * 45}ms` }}>
                  <span style={{ width: 28, height: 28, flexShrink: 0, borderRadius: 9, display: 'grid', placeItems: 'center', border: `1px solid ${setting === false ? theme.border : tone(theme.business, 18)}`, background: setting === false ? theme.hover : tone(theme.business, 8), color: setting === false ? theme.tertiary : theme.business, fontWeight: 650, fontSize: 11 }}>{index + 1}</span>
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, lineHeight: '21px' }}>{label}</div>
                    <div style={{ marginTop: 2, fontSize: 11, lineHeight: '17px', color: theme.tertiary }}>{description}</div>
                  </div>
                  <select
                    aria-label={t('settings.agents.nodeSetting', { agent: label })}
                    value={setting == null ? 'inherit' : String(setting)}
                    disabled={!snapshot.writable || saving}
                    aria-busy={saving}
                    onChange={event => {
                      const selected = event.currentTarget.value
                      void saveField(field, selected === 'inherit' ? null : selected === 'true')
                    }}
                    style={{ minHeight: 36, minWidth: 112, flexShrink: 0, border: `1px solid ${setting == null ? theme.borderStrong : tone(theme.business, 28)}`, borderRadius: theme.radiusSmall, padding: '7px 9px', background: theme.input, color: setting === false ? theme.tertiary : theme.primary, font: 'inherit', fontSize: 12, opacity: saving ? 0.5 : 1 }}
                  >
                    <option value="inherit">{t('settings.agents.inherit')}</option>
                    <option value="true">{t('settings.agents.enable')}</option>
                    <option value="false">{t('settings.agents.skip')}</option>
                  </select>
                  {saving ? <span role="status" className="helios-icon-label" style={{ width: '100%', justifyContent: 'flex-end', fontSize: 11, color: theme.tertiary }}><span className="helios-spinner" />{t('settings.agents.saving', { agent: label })}</span> : null}
                </div>
              )
            })}
          </div>
          {warnings.length ? (
            <details open className="helios-details" style={{ ...panelStyle, background: tone(theme.warning, 6), borderColor: tone(theme.warning, 24), color: theme.warning }}>
              <summary style={{ color: theme.warning, fontWeight: 600 }}><Icon className="helios-chevron" name="chevron" size={13} /><Icon name="alert" size={15} />{t('settings.warning.summary', { count: warnings.length })}</summary>
              <div className="helios-details-body" style={{ marginTop: 8, paddingLeft: 21, fontSize: 12, lineHeight: 1.65 }}>
                {warnings.map(warning => <div key={warning} style={{ marginTop: 4 }}>{warning}</div>)}
              </div>
            </details>
          ) : null}
          <details className="helios-details" style={{ ...panelStyle, background: theme.inset, color: theme.tertiary }}>
            <summary><Icon className="helios-chevron" name="chevron" size={13} />{t('settings.builtin.summary')}</summary>
            <div className="helios-details-body" style={{ marginTop: 7, fontSize: 12, lineHeight: 1.7 }}>
              {t('settings.builtin.body')}
            </div>
          </details>
          {currentNotice?.text ? (
            <p role={currentNotice.error ? 'alert' : 'status'} className="helios-notice" style={{ margin: 0, borderColor: tone(currentNotice.error ? theme.error : theme.success, 20), background: tone(currentNotice.error ? theme.error : theme.success, 6), color: currentNotice.error ? theme.error : theme.success, fontSize: 12 }}>
              <Icon name={currentNotice.error ? 'alert' : 'check'} size={15} />{currentNotice.text}
            </p>
          ) : null}
        </section>
      ) : tab === 'repositories' ? (
        <section className="helios-tab-panel" id={`${tabIdPrefix}-repositories-panel`} role="tabpanel" aria-labelledby={`${tabIdPrefix}-repositories-tab`} style={{ display: 'grid', gap: 12 }}>
          <div style={{ padding: '0 2px' }}>
            <h3 style={{ margin: '0 0 5px', fontSize: 15, fontWeight: 650 }}>{t('settings.repositories.title')}</h3>
            <p style={{ margin: 0, fontSize: 12, color: theme.tertiary, lineHeight: 1.65 }}>
              {t('settings.repositories.description')}
            </p>
          </div>
          <ProjectRegistryEditor
            value={value.projectRegistry ?? ''}
            writable={snapshot.writable}
            onSave={saveProjectRegistry}
            pickDirectory={pickDirectory}
            t={t}
          />
          <div style={{ ...panelStyle, display: 'grid', gap: 12 }}>
            <textarea
              aria-label={t('settings.repositories.scanLabel')}
              aria-invalid={invalidRoots.length > 0}
              aria-describedby={invalidRoots.length ? `${tabIdPrefix}-repository-error` : undefined}
              rows={6}
              value={repositoryRoots}
              disabled={!snapshot.writable || savingRepositoryRoots || Boolean(staleDraft)}
              onChange={event => {
                setRepositoryRoots(event.currentTarget.value)
                setRepositoryRootsDirty(true)
                setNotice({ text: '', error: false, tab: 'repositories' })
              }}
              placeholder={t('settings.repositories.placeholder')}
              style={{ width: '100%', resize: 'vertical', border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusMedium, padding: 11, font: 'inherit', fontSize: 13, lineHeight: 1.6, background: theme.input, color: theme.primary, opacity: savingRepositoryRoots ? 0.55 : 1 }}
            />
            {invalidRoots.length ? <div id={`${tabIdPrefix}-repository-error`} role="alert" style={{ color: theme.error, fontSize: 12, lineHeight: 1.6 }}>{t('settings.repositories.invalid', { paths: invalidRoots.join(t('card.listSeparator')) })}</div> : null}
            <div style={{ fontSize: 11, lineHeight: 1.7, color: theme.tertiary }}>
              {t('settings.repositories.hint')}
            </div>
            <div style={{ padding: 10, borderRadius: theme.radiusSmall, background: tone(theme.warning, 6), color: theme.warning, fontSize: 11, lineHeight: 1.7 }}>
              {t('settings.repositories.warning')}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
              {currentNotice?.text ? <span role={currentNotice.error ? 'alert' : 'status'} style={{ flex: 1, minWidth: 180, fontSize: 12, color: currentNotice.error ? theme.error : theme.success }}>{currentNotice.text}</span> : null}
              {repositoryRootsDirty ? <button type="button" className="helios-settings-discard" disabled={savingRepositoryRoots} onClick={discardRepositoryRoots}>{t('settings.discardChanges')}</button> : null}
              <button
                type="button"
                disabled={!snapshot.writable || savingRepositoryRoots || !repositoryRootsDirty || invalidRoots.length > 0}
                onClick={() => void saveRepositoryRoots()}
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: 0, borderRadius: theme.radiusMedium, minHeight: 38, padding: '8px 16px', background: theme.button, color: theme.primaryForeground, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: !snapshot.writable || savingRepositoryRoots || !repositoryRootsDirty || invalidRoots.length > 0 ? 'default' : 'pointer', opacity: !snapshot.writable || savingRepositoryRoots || !repositoryRootsDirty || invalidRoots.length > 0 ? 0.4 : 1 }}
              >{savingRepositoryRoots ? <span className="helios-spinner" /> : <Icon name="check" size={14} />}{savingRepositoryRoots ? t('settings.repositories.saving') : t('settings.repositories.save')}</button>
            </div>
          </div>
        </section>
      ) : (
        <section className="helios-tab-panel" id={`${tabIdPrefix}-agents-panel`} role="tabpanel" aria-labelledby={`${tabIdPrefix}-agents-tab`} style={{ display: 'grid', gap: 12 }}>
          <div style={{ padding: '0 2px' }}>
            <h3 style={{ margin: '0 0 5px', fontSize: 15, fontWeight: 650 }}>{t('settings.prompts.title')}</h3>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.65, color: theme.tertiary }}>{t('settings.prompts.description')}</p>
          </div>
          <div style={{ display: 'grid', gap: 9 }}>
            {promptAgents.map((id, index) => {
              const label = t(`settings.agents.${id}.label`)
              const description = t(`settings.agents.${id}.description`)
              const configured = Boolean(id === 'conflict-fix' ? value.conflictFixPrompt : value[`${id}Prompt`])
              return (
                <details className="helios-agent-details" key={id} style={{ ...panelStyle, padding: 0, animationDelay: `${index * 55}ms` }}>
                  <summary style={{ padding: '13px 14px' }}>
                    <span style={{ display: 'grid', placeItems: 'center', width: 28, height: 28, flexShrink: 0, borderRadius: 9, background: tone(theme.business, 8), color: theme.business, fontSize: 11, fontWeight: 650 }}>{index + 1}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 13 }}>{label}</strong>
                        <span style={{ borderRadius: 999, padding: '1px 7px', background: configured ? tone(theme.success, 9) : theme.hover, color: configured ? theme.success : theme.tertiary, fontSize: 11, fontWeight: 500 }}>{configured ? t('settings.prompts.configured') : t('settings.prompts.unconfigured')}</span>
                      </div>
                      <div style={{ marginTop: 2, overflow: 'hidden', color: theme.tertiary, fontSize: 11, fontWeight: 400, textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{description}</div>
                    </div>
                    <Icon className="helios-agent-chevron" name="chevron" size={15} />
                  </summary>
                  <div className="helios-agent-editor" style={{ padding: '0 14px 14px' }}>
                    <textarea
                      aria-label={t('settings.prompts.aria', { agent: label })}
                      rows={4}
                      value={prompts[id] ?? ''}
                      disabled={!snapshot.writable || savingPrompts || Boolean(staleDraft)}
                      onChange={event => {
                        const nextValue = event.currentTarget.value
                        setPrompts(current => ({ ...current, [id]: nextValue }))
                        setPromptsDirty(true)
                        setDiscardedPrompts(undefined)
                        setNotice({ text: '', error: false, tab: 'agents' })
                      }}
                      placeholder={t('settings.prompts.placeholder', { agent: label })}
                      style={{ width: '100%', resize: 'vertical', border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusMedium, padding: 11, font: 'inherit', fontSize: 13, lineHeight: 1.6, background: theme.input, color: theme.primary, opacity: savingPrompts ? 0.55 : 1 }}
                    />
                  </div>
                </details>
              )
            })}
          </div>
          {promptsDirty || savingPrompts || agentNotice?.text ? (
            <div className="helios-save-bar" style={{ position: 'sticky', zIndex: 2, bottom: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12, flexWrap: 'wrap', padding: '11px 12px', border: `1px solid ${theme.border}`, borderRadius: theme.radiusMedium, background: tone(theme.base, 88), boxShadow: `0 -6px 20px ${tone(theme.base, 65)}` }}>
              {promptsDirty && !agentNotice?.text ? <span role="status" style={{ fontSize: 12, color: theme.warning }}>{t('settings.prompts.unsaved')}</span> : null}
              {agentNotice?.text ? <span role={agentNotice.error ? 'alert' : 'status'} style={{ fontSize: 12, color: agentNotice.error ? theme.error : theme.success }}>{agentNotice.text}</span> : null}
              {discardedPrompts && !promptsDirty ? <button type="button" className="helios-link-button" onClick={undoDiscardPrompts}>{t('settings.undoDiscard')}</button> : null}
              {promptsDirty ? <button type="button" className="helios-settings-discard" disabled={savingPrompts} onClick={discardPrompts}>{t('settings.discardAllPrompts')}</button> : null}
              <button
                type="button"
                disabled={!snapshot.writable || savingPrompts || !promptsDirty}
                onClick={() => void savePrompts()}
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, border: 0, borderRadius: theme.radiusMedium, minHeight: 38, padding: '8px 16px', background: theme.button, color: theme.primaryForeground, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: !snapshot.writable || savingPrompts || !promptsDirty ? 'default' : 'pointer', opacity: !snapshot.writable || savingPrompts || !promptsDirty ? 0.4 : 1 }}
              >{savingPrompts ? <span className="helios-spinner" /> : <Icon name="check" size={14} />}{savingPrompts ? t('settings.prompts.saving') : t('settings.prompts.save')}</button>
            </div>
          ) : null}
        </section>
      )}
    </div>
  )
}
