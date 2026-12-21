import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type {
  ProjectRecord,
  ProjectRegistry,
  RepositoryCopyRule,
  RepositoryPreview,
  RepositoryRecord,
} from '../project-schema.js'
import {
  parseProjectRegistry,
  removeProject,
  removeRepository,
  repositoriesOfProject,
  serializeProjectRegistry,
  unassignedRepositories,
  upsertProject,
  upsertRepository,
} from '../project-schema.js'
import type { HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import { theme, tone } from './theme.js'

export interface ProjectRegistryEditorProps {
  value: string
  writable: boolean
  onSave: (value: string) => Promise<boolean>
  pickDirectory?: (() => Promise<string | null>) | undefined
  t: HeliosTranslate
}

const panelStyle = {
  border: `1px solid ${theme.settingsBorder}`,
  borderRadius: theme.radiusLarge,
  padding: '14px 16px',
  background: theme.settingsCard,
  color: theme.primary,
} as const

const DRAFT_KEY = 'helios-project-registry-draft-v1'

function now(): string {
  return new Date().toISOString()
}

function newId(prefix: string): string {
  const crypto = globalThis.crypto
  if (crypto && typeof crypto.randomUUID === 'function') return `${prefix}-${crypto.randomUUID()}`
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function validRepositoryPath(path: string): boolean {
  const value = path.trim()
  return value.startsWith('/') || value.startsWith('~/') || value.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(value)
}

function argumentsOf(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

function textOf(command: { command: string[] } | undefined): string {
  return command?.command.join('\n') ?? ''
}

function tagsOf(text: string): string[] {
  return [...new Set(text.split(/[,\n，、]/).map(tag => tag.trim()).filter(Boolean))].slice(0, 20)
}

function tagsText(tags: string[]): string {
  return tags.join(', ')
}

function copyRulesOf(text: string, existing: RepositoryCopyRule[]): RepositoryCopyRule[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 100).map(pattern => {
    const previous = existing.find(rule => rule.pattern === pattern)
    return previous ?? { pattern, required: false, mode: 'missing' }
  })
}

function copyRulesText(rules: RepositoryCopyRule[]): string {
  return rules.map(rule => rule.pattern).join('\n')
}

function commandOf(
  text: string,
  existing: RepositoryRecord['profile']['init'] | RepositoryRecord['profile']['preview'] | undefined,
): RepositoryRecord['profile']['init'] {
  const command = argumentsOf(text)
  if (!command.length) return undefined
  return {
    command,
    cwd: existing?.cwd ?? 'worktree',
    timeoutMs: existing?.timeoutMs ?? 600_000,
    ...(existing?.env ? { env: existing.env } : {}),
    shell: existing?.shell ?? false,
  }
}

function previewOf(text: string, readyUrl: string, existing: RepositoryPreview | undefined): RepositoryPreview | undefined {
  const command = commandOf(text, existing)
  if (!command) return undefined
  return {
    ...command,
    cwd: 'repository',
    ...(readyUrl.trim() ? { readyUrl: readyUrl.trim() } : {}),
    readyTimeoutMs: existing?.readyTimeoutMs ?? 120_000,
  }
}

function fieldStyle(): CSSProperties {
  return {
    width: '100%',
    border: `1px solid ${theme.borderStrong}`,
    borderRadius: theme.radiusSmall,
    padding: '8px 10px',
    background: theme.input,
    color: theme.primary,
    font: 'inherit',
    fontSize: 12,
    lineHeight: 1.55,
  }
}

function labelStyle(): CSSProperties {
  return { display: 'grid', gap: 5, fontSize: 11, color: theme.tertiary }
}

function actionButton(disabled = false): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    minHeight: 32,
    border: `1px solid ${theme.borderStrong}`,
    borderRadius: theme.radiusSmall,
    padding: '5px 10px',
    background: theme.input,
    color: disabled ? theme.tertiary : theme.primary,
    font: 'inherit',
    fontSize: 12,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.55 : 1,
  }
}

function primaryButton(disabled = false): CSSProperties {
  return {
    ...actionButton(disabled),
    border: 0,
    background: theme.button,
    color: theme.primaryForeground,
    fontWeight: 600,
  }
}

export function ProjectRegistryEditor({ value, writable, onSave, pickDirectory, t }: ProjectRegistryEditorProps) {
  const initial = useMemo(() => parseProjectRegistry(value), [value])
  const [restored] = useState<ProjectRegistry | undefined>(() => {
    if (typeof window === 'undefined') return undefined
    try {
      const draft = window.sessionStorage.getItem(DRAFT_KEY)
      if (!draft) return undefined
      const parsed = parseProjectRegistry(draft)
      if (parsed.error) return undefined
      if (serializeProjectRegistry(parsed.registry) === serializeProjectRegistry(initial.registry)) {
        window.sessionStorage.removeItem(DRAFT_KEY)
        return undefined
      }
      return parsed.registry
    } catch {
      return undefined
    }
  })
  const [registry, setRegistry] = useState<ProjectRegistry>(restored ?? initial.registry)
  const [dirty, setDirty] = useState(Boolean(restored))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(initial.error ?? '')
  const [notice, setNotice] = useState<{ text: string; error: boolean } | undefined>(restored
    ? { text: t('settings.projects.draftRestored'), error: false }
    : undefined)
  const [projectDraft, setProjectDraft] = useState<ProjectRecord | undefined>()
  const [repoDraft, setRepoDraft] = useState<RepositoryRecord | undefined>()
  const [repoInitText, setRepoInitText] = useState('')
  const [repoPreviewText, setRepoPreviewText] = useState('')
  const [repoReadyUrl, setRepoReadyUrl] = useState('')
  const [repoCopyText, setRepoCopyText] = useState('')
  const [repoTagsText, setRepoTagsText] = useState('')
  const lastValue = useRef(value)

  useEffect(() => {
    if (dirty) return
    if (value === lastValue.current) return
    lastValue.current = value
    const next = parseProjectRegistry(value)
    setRegistry(next.registry)
    setError(next.error ?? '')
  }, [value, dirty])

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      if (dirty) window.sessionStorage.setItem(DRAFT_KEY, serializeProjectRegistry(registry))
      else window.sessionStorage.removeItem(DRAFT_KEY)
    } catch {
      // Session storage may be unavailable in hardened browsers.
    }
  }, [dirty, registry])

  const update = (next: ProjectRegistry): void => {
    setRegistry(next)
    setDirty(true)
    setNotice(undefined)
  }

  const beginProject = (project?: ProjectRecord): void => {
    setProjectDraft(project ?? {
      id: newId('project'),
      name: '',
      description: '',
      createdAt: now(),
      updatedAt: now(),
    })
    setRepoDraft(undefined)
    setNotice(undefined)
  }

  const beginRepository = (projectId?: string, repository?: RepositoryRecord): void => {
    const next = repository ?? {
      id: newId('repo'),
      ...(projectId ? { projectId } : {}),
      name: '',
      path: '',
      kind: 'git' as const,
      description: '',
      tags: [],
      profile: { copyIgnored: [] },
      createdAt: now(),
      updatedAt: now(),
    }
    setRepoDraft(next)
    setRepoInitText(textOf(next.profile.init))
    setRepoPreviewText(textOf(next.profile.preview))
    setRepoReadyUrl(next.profile.preview?.readyUrl ?? '')
    setRepoCopyText(copyRulesText(next.profile.copyIgnored))
    setRepoTagsText(tagsText(next.tags))
    setProjectDraft(undefined)
    setNotice(undefined)
  }

  const saveProjectDraft = (): void => {
    if (!projectDraft) return
    if (!projectDraft.name.trim()) {
      setNotice({ text: t('settings.projects.nameRequired'), error: true })
      return
    }
    const { baseBranch: _baseBranch, ...projectRest } = projectDraft
    const baseBranch = projectDraft.baseBranch?.trim()
    update(upsertProject(registry, {
      ...projectRest,
      name: projectDraft.name.trim(),
      description: projectDraft.description.trim(),
      ...(baseBranch ? { baseBranch } : {}),
      updatedAt: now(),
    }))
    setProjectDraft(undefined)
  }

  const saveRepositoryDraft = (): void => {
    if (!repoDraft) return
    if (!repoDraft.path.trim() || !repoDraft.name.trim()) {
      setNotice({ text: t('settings.projects.repoRequired'), error: true })
      return
    }
    if (!validRepositoryPath(repoDraft.path)) {
      setNotice({ text: t('settings.projects.pathInvalid'), error: true })
      return
    }
    const init = commandOf(repoInitText, repoDraft.profile.init)
    const preview = previewOf(repoPreviewText, repoReadyUrl, repoDraft.profile.preview)
    update(upsertRepository(registry, {
      ...repoDraft,
      name: repoDraft.name.trim(),
      path: repoDraft.path.trim(),
      description: repoDraft.description.trim(),
      tags: tagsOf(repoTagsText),
      ...(repoDraft.projectId ? { projectId: repoDraft.projectId } : {}),
      profile: {
        copyIgnored: copyRulesOf(repoCopyText, repoDraft.profile.copyIgnored),
        ...(init ? { init } : {}),
        ...(preview ? { preview } : {}),
      },
      updatedAt: now(),
    }))
    setRepoDraft(undefined)
  }

  const persist = async (): Promise<void> => {
    if (!dirty || saving) return
    let json: string
    try {
      json = serializeProjectRegistry(registry)
    } catch (nextError) {
      setNotice({ text: nextError instanceof Error ? nextError.message : String(nextError), error: true })
      return
    }
    setSaving(true)
    setNotice(undefined)
    try {
      const ok = await onSave(json)
      if (ok) {
        setDirty(false)
        setNotice({ text: t('settings.projects.saved'), error: false })
      } else {
        setNotice({ text: t('settings.projects.rejected'), error: true })
      }
    } catch (nextError) {
      setNotice({ text: nextError instanceof Error ? nextError.message : String(nextError), error: true })
    } finally {
      setSaving(false)
    }
  }

  const discard = (): void => {
    lastValue.current = value
    if (typeof window !== 'undefined') window.sessionStorage.removeItem(DRAFT_KEY)
    const next = parseProjectRegistry(value)
    setRegistry(next.registry)
    setError(next.error ?? '')
    setDirty(false)
    setNotice({ text: t('settings.projects.discarded'), error: false })
    setProjectDraft(undefined)
    setRepoDraft(undefined)
  }

  const chooseDirectory = async (): Promise<void> => {
    if (!pickDirectory || !repoDraft) return
    try {
      const path = await pickDirectory()
      if (!path) return
      setRepoDraft(current => current
        ? { ...current, path, name: current.name.trim() || baseName(path) }
        : current)
    } catch (nextError) {
      setNotice({ text: nextError instanceof Error ? nextError.message : String(nextError), error: true })
    }
  }

  const renderRepository = (repository: RepositoryRecord): ReactElement => (
    <div key={repository.id} style={{ display: 'grid', gap: 7, borderTop: `1px solid ${tone(theme.border, 60)}`, paddingTop: 10 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 12 }}>{repository.name}</strong>
            <span style={{ borderRadius: 999, padding: '1px 6px', background: theme.hover, color: theme.tertiary, fontSize: 10 }}>{repository.kind === 'git' ? 'Git' : t('settings.projects.folder')}</span>
            {repository.tags.slice(0, 4).map(tag => <span key={tag} style={{ borderRadius: 999, padding: '1px 6px', background: tone(theme.business, 8), color: theme.business, fontSize: 10 }}>{tag}</span>)}
          </div>
          <div style={{ marginTop: 3, color: theme.tertiary, fontSize: 11, wordBreak: 'break-all' }}>{repository.path}</div>
          {repository.description ? <div style={{ marginTop: 4, color: theme.secondary, fontSize: 11, lineHeight: 1.6 }}>{repository.description}</div> : null}
        </div>
        <div style={{ display: 'flex', gap: 5 }}>
          <button type="button" style={actionButton(!writable)} disabled={!writable} onClick={() => beginRepository(repository.projectId, repository)}>{t('settings.projects.edit')}</button>
          <button type="button" style={actionButton(!writable)} disabled={!writable} onClick={() => update(removeRepository(registry, repository.id))}>{t('settings.projects.remove')}</button>
        </div>
      </div>
    </div>
  )

  return (
    <section style={{ ...panelStyle, display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h4 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 650 }}>{t('settings.projects.title')}</h4>
          <div style={{ color: theme.tertiary, fontSize: 11, lineHeight: 1.65 }}>{t('settings.projects.description')}</div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" style={primaryButton(!writable)} disabled={!writable} onClick={() => beginProject()}>{t('settings.projects.addProject')}</button>
          <button type="button" style={primaryButton(!writable || !dirty || saving)} disabled={!writable || !dirty || saving} onClick={() => void persist()}>{saving ? t('settings.projects.saving') : t('settings.projects.save')}</button>
          <button type="button" style={actionButton(!dirty || saving)} disabled={!dirty || saving} onClick={discard}>{t('settings.projects.discard')}</button>
        </div>
      </div>

      {error ? <div role="alert" style={{ padding: 9, borderRadius: theme.radiusSmall, background: tone(theme.error, 7), color: theme.error, fontSize: 11, lineHeight: 1.6 }}>{error}</div> : null}
      {notice?.text ? <div role={notice.error ? 'alert' : 'status'} style={{ padding: 9, borderRadius: theme.radiusSmall, background: tone(notice.error ? theme.error : theme.success, 7), color: notice.error ? theme.error : theme.success, fontSize: 11, lineHeight: 1.6 }}>{notice.text}</div> : null}

      {projectDraft ? (
        <form style={{ display: 'grid', gap: 9, padding: 11, border: `1px solid ${tone(theme.business, 22)}`, borderRadius: theme.radiusMedium, background: tone(theme.business, 4) }} onSubmit={event => { event.preventDefault(); saveProjectDraft() }}>
          <strong style={{ fontSize: 12 }}>{registry.projects.some(project => project.id === projectDraft.id) ? t('settings.projects.editProject') : t('settings.projects.newProject')}</strong>
          <label style={labelStyle()}>{t('settings.projects.name')}<input aria-label={t('settings.projects.name')} autoFocus maxLength={120} style={fieldStyle()} value={projectDraft.name} onChange={event => setProjectDraft({ ...projectDraft, name: event.currentTarget.value })} /></label>
          <label style={labelStyle()}>{t('settings.projects.projectDescription')}<textarea aria-label={t('settings.projects.projectDescription')} maxLength={2000} rows={2} style={fieldStyle()} value={projectDraft.description} onChange={event => setProjectDraft({ ...projectDraft, description: event.currentTarget.value })} /></label>
          <label style={labelStyle()}>{t('settings.projects.baseBranch')}<input aria-label={t('settings.projects.baseBranch')} maxLength={200} style={fieldStyle()} placeholder="release/260100" value={projectDraft.baseBranch ?? ''} onChange={event => setProjectDraft({ ...projectDraft, baseBranch: event.currentTarget.value })} /></label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" style={actionButton()} onClick={() => setProjectDraft(undefined)}>{t('settings.projects.cancel')}</button>
            <button type="submit" style={primaryButton()}>{t('settings.projects.apply')}</button>
          </div>
        </form>
      ) : null}

      {repoDraft ? (
        <form style={{ display: 'grid', gap: 9, padding: 11, border: `1px solid ${tone(theme.business, 22)}`, borderRadius: theme.radiusMedium, background: tone(theme.business, 4) }} onSubmit={event => { event.preventDefault(); saveRepositoryDraft() }}>
          <strong style={{ fontSize: 12 }}>{registry.repositories.some(repository => repository.id === repoDraft.id) ? t('settings.projects.editRepository') : t('settings.projects.newRepository')}</strong>
          <label style={labelStyle()}>{t('settings.projects.repoName')}<input aria-label={t('settings.projects.repoName')} autoFocus maxLength={200} style={fieldStyle()} value={repoDraft.name} onChange={event => setRepoDraft({ ...repoDraft, name: event.currentTarget.value })} /></label>
          <label style={labelStyle()}>
            {t('settings.projects.path')}
            <span style={{ display: 'flex', gap: 6 }}>
              <input aria-label={t('settings.projects.path')} maxLength={4096} style={{ ...fieldStyle(), flex: 1 }} value={repoDraft.path} onChange={event => {
                const path = event.currentTarget.value
                setRepoDraft(current => current ? { ...current, path, name: current.name.trim() || baseName(path) } : current)
              }} />
              {pickDirectory ? <button type="button" style={actionButton()} onClick={() => void chooseDirectory()}>{t('settings.projects.choose')}</button> : null}
            </span>
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 9 }}>
            <label style={labelStyle()}>{t('settings.projects.project')}
              <select aria-label={t('settings.projects.project')} style={fieldStyle()} value={repoDraft.projectId ?? ''} onChange={event => {
                const projectId = event.currentTarget.value
                setRepoDraft(current => {
                  if (!current) return current
                  if (!projectId) {
                    const { projectId: _removed, ...rest } = current
                    return rest
                  }
                  return { ...current, projectId }
                })
              }}>
                <option value="">{t('settings.projects.unassigned')}</option>
                {registry.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            </label>
            <label style={labelStyle()}>{t('settings.projects.kind')}
              <select aria-label={t('settings.projects.kind')} style={fieldStyle()} value={repoDraft.kind} onChange={event => setRepoDraft({ ...repoDraft, kind: event.currentTarget.value as 'git' | 'folder' })}>
                <option value="git">{t('settings.projects.kindGit')}</option>
                <option value="folder">{t('settings.projects.kindFolder')}</option>
              </select>
            </label>
          </div>
          <label style={labelStyle()}>{t('settings.projects.repoDescription')}<textarea aria-label={t('settings.projects.repoDescription')} maxLength={2000} rows={2} style={fieldStyle()} placeholder={t('settings.projects.repoDescriptionPlaceholder')} value={repoDraft.description} onChange={event => setRepoDraft({ ...repoDraft, description: event.currentTarget.value })} /></label>
          <label style={labelStyle()}>{t('settings.projects.tags')}<input aria-label={t('settings.projects.tags')} maxLength={1100} style={fieldStyle()} placeholder="backend, order, java" value={repoTagsText} onChange={event => setRepoTagsText(event.currentTarget.value)} /></label>
          <label style={labelStyle()}>{t('settings.projects.copyIgnored')}<textarea aria-label={t('settings.projects.copyIgnored')} maxLength={50000} rows={3} style={fieldStyle()} placeholder={t('settings.projects.copyIgnoredPlaceholder')} value={repoCopyText} onChange={event => setRepoCopyText(event.currentTarget.value)} /></label>
          <label style={labelStyle()}>{t('settings.projects.init')}<textarea aria-label={t('settings.projects.init')} maxLength={25000} rows={3} style={fieldStyle()} placeholder={t('settings.projects.commandPlaceholder')} value={repoInitText} onChange={event => setRepoInitText(event.currentTarget.value)} /></label>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', gap: 9 }}>
            <label style={labelStyle()}>{t('settings.projects.preview')}<textarea aria-label={t('settings.projects.preview')} maxLength={25000} rows={3} style={fieldStyle()} placeholder={t('settings.projects.commandPlaceholder')} value={repoPreviewText} onChange={event => setRepoPreviewText(event.currentTarget.value)} /></label>
            <label style={labelStyle()}>{t('settings.projects.readyUrl')}<input aria-label={t('settings.projects.readyUrl')} maxLength={1000} style={fieldStyle()} placeholder="http://127.0.0.1:{port}/" value={repoReadyUrl} onChange={event => setRepoReadyUrl(event.currentTarget.value)} /></label>
          </div>
          <div style={{ color: theme.tertiary, fontSize: 10, lineHeight: 1.6 }}>{t('settings.projects.commandHint')}</div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" style={actionButton()} onClick={() => setRepoDraft(undefined)}>{t('settings.projects.cancel')}</button>
            <button type="submit" style={primaryButton()}>{t('settings.projects.apply')}</button>
          </div>
        </form>
      ) : null}

      {!registry.projects.length && !registry.repositories.length ? (
        <div style={{ padding: 11, borderRadius: theme.radiusSmall, background: theme.inset, color: theme.tertiary, fontSize: 11, lineHeight: 1.65 }}>{t('settings.projects.empty')}</div>
      ) : null}

      {registry.projects.map(project => {
        const repositories = repositoriesOfProject(registry, project.id)
        return (
          <div key={project.id} style={{ display: 'grid', gap: 9, padding: 11, border: `1px solid ${theme.border}`, borderRadius: theme.radiusMedium }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13 }}>{project.name}</strong>
                  {project.baseBranch ? <span style={{ borderRadius: 999, padding: '1px 7px', background: tone(theme.business, 8), color: theme.business, fontSize: 10 }}>{project.baseBranch}</span> : null}
                </div>
                {project.description ? <div style={{ marginTop: 4, color: theme.secondary, fontSize: 11, lineHeight: 1.65 }}>{project.description}</div> : null}
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                <button type="button" style={actionButton(!writable)} disabled={!writable} onClick={() => beginRepository(project.id)}>{t('settings.projects.addRepository')}</button>
                <button type="button" style={actionButton(!writable)} disabled={!writable} onClick={() => beginProject(project)}>{t('settings.projects.edit')}</button>
                <button type="button" style={actionButton(!writable)} disabled={!writable} onClick={() => update(removeProject(registry, project.id))}>{t('settings.projects.remove')}</button>
              </div>
            </div>
            {repositories.length ? repositories.map(renderRepository) : <div style={{ color: theme.tertiary, fontSize: 11 }}>{t('settings.projects.noRepositories')}</div>}
          </div>
        )
      })}

      {unassignedRepositories(registry).length ? (
        <div style={{ display: 'grid', gap: 9, padding: 11, border: `1px dashed ${theme.borderStrong}`, borderRadius: theme.radiusMedium }}>
          <strong style={{ fontSize: 12 }}>{t('settings.projects.unassignedTitle')}</strong>
          {unassignedRepositories(registry).map(renderRepository)}
        </div>
      ) : null}
    </section>
  )
}
