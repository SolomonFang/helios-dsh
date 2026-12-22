import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type {
  RecentRepository,
  RepositoryCommand,
  RepositoryCopyRule,
  RepositoryPreview,
  RepositoryRecord,
  RepositoryRegistry,
} from '../project-schema.js'
import {
  parseProjectRegistry,
  removeRepository,
  serializeProjectRegistry,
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
  discoverRepositories?: ((root: string) => Promise<{ repositories: RecentRepository[]; warnings: string[] }>) | undefined
  t: HeliosTranslate
}

const panelStyle = {
  border: `1px solid ${theme.settingsBorder}`,
  borderRadius: theme.radiusLarge,
  padding: '14px 16px',
  background: theme.settingsCard,
  color: theme.primary,
} as const

const DRAFT_KEY = 'helios-repository-registry-draft-v2'

function now(): string {
  return new Date().toISOString()
}

function newId(): string {
  const crypto = globalThis.crypto
  if (crypto && typeof crypto.randomUUID === 'function') return `repo-${crypto.randomUUID()}`
  return `repo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function validRepositoryPath(path: string): boolean {
  const value = path.trim()
  return value.startsWith('/') || value.startsWith('~/') || value.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(value)
}

function splitCommand(input: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quoted = false
  let escaped = false
  let present = false
  for (const character of input) {
    if (escaped) {
      current += character
      escaped = false
      continue
    }
    if (character === '\\') {
      escaped = true
      present = true
      continue
    }
    if (character === '"') {
      quoted = !quoted
      present = true
      continue
    }
    if (!quoted && /\s/.test(character)) {
      if (present) tokens.push(current)
      current = ''
      present = false
      continue
    }
    current += character
    present = true
  }
  if (escaped) current += '\\'
  if (present) tokens.push(current)
  return tokens
}

function copyPatterns(text: string): string[] {
  return [...new Set(text.split(/[,\n，、]/).map(pattern => pattern.trim()).filter(Boolean))].slice(0, 100)
}

function copyRules(text: string, existing: RepositoryCopyRule[]): RepositoryCopyRule[] {
  return copyPatterns(text).map(pattern => existing.find(rule => rule.pattern === pattern) ?? { pattern, required: false, mode: 'missing' })
}

function commandOf(text: string, existing: RepositoryCommand | RepositoryPreview | undefined, cwd: 'worktree' | 'repository'): RepositoryCommand | undefined {
  const command = splitCommand(text)
  if (!command.length) return undefined
  return {
    command,
    cwd,
    timeoutMs: existing?.timeoutMs ?? 600_000,
    ...(existing?.env ? { env: existing.env } : {}),
    shell: existing?.shell ?? false,
  }
}

function previewOf(text: string, readyUrl: string, existing: RepositoryPreview | undefined, preservedCommand?: string[]): RepositoryPreview | undefined {
  const command = preservedCommand
    ? {
      command: [...preservedCommand],
      cwd: 'repository' as const,
      timeoutMs: existing?.timeoutMs ?? 600_000,
      ...(existing?.env ? { env: existing.env } : {}),
      shell: existing?.shell ?? false,
    }
    : commandOf(text, existing, 'repository')
  if (!command) return undefined
  return {
    ...command,
    ...(readyUrl.trim() ? { readyUrl: readyUrl.trim() } : {}),
    readyTimeoutMs: existing?.readyTimeoutMs ?? 120_000,
  }
}

function tagsOf(text: string): string[] {
  return [...new Set(text.split(/[,\n，、]/).map(tag => tag.trim()).filter(Boolean))].slice(0, 20)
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

function formatDate(value: string | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

function emptyRepository(): RepositoryRecord {
  const timestamp = now()
  return {
    id: newId(),
    name: '',
    path: '',
    kind: 'git',
    description: '',
    tags: [],
    profile: { copyIgnored: [] },
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

export function ProjectRegistryEditor({ value, writable, onSave, pickDirectory, discoverRepositories, t }: ProjectRegistryEditorProps) {
  const initial = useMemo(() => parseProjectRegistry(value), [value])
  const [restored] = useState<RepositoryRegistry | undefined>(() => {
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
  const [registry, setRegistry] = useState<RepositoryRegistry>(restored ?? initial.registry)
  const [dirty, setDirty] = useState(Boolean(restored))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(initial.error ?? '')
  const [notice, setNotice] = useState<{ text: string; error: boolean } | undefined>(restored
    ? { text: t('settings.repositories.draftRestored'), error: false }
    : undefined)
  const [draft, setDraft] = useState<RepositoryRecord | undefined>()
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [kind, setKind] = useState<'git' | 'folder'>('git')
  const [copyText, setCopyText] = useState('')
  const [initText, setInitText] = useState('')
  const [initOriginal, setInitOriginal] = useState('')
  const [previewText, setPreviewText] = useState('')
  const [previewOriginal, setPreviewOriginal] = useState('')
  const [readyUrl, setReadyUrl] = useState('')
  const [mode, setMode] = useState<'discover' | 'manual'>('discover')
  const [discoveryRoot, setDiscoveryRoot] = useState('')
  const [discovered, setDiscovered] = useState<RecentRepository[]>([])
  const [discoveryWarnings, setDiscoveryWarnings] = useState<string[]>([])
  const [discovering, setDiscovering] = useState(false)
  const lastValue = useRef(value)

  useEffect(() => {
    if (dirty || value === lastValue.current) return
    lastValue.current = value
    const next = parseProjectRegistry(value)
    setRegistry(next.registry)
    setError(next.error ?? '')
  }, [value, dirty])

  useEffect(() => {
    try {
      if (dirty) window.sessionStorage.setItem(DRAFT_KEY, serializeProjectRegistry(registry))
      else window.sessionStorage.removeItem(DRAFT_KEY)
    } catch {
      // Session storage may be unavailable in hardened browsers.
    }
  }, [dirty, registry])

  const update = (next: RepositoryRegistry): void => {
    setRegistry(next)
    setDirty(true)
    setNotice(undefined)
  }

  const loadDraft = (repository: RepositoryRecord, nextMode: 'discover' | 'manual' = 'manual'): void => {
    setDraft(repository)
    setName(repository.name)
    setPath(repository.path)
    setDescription(repository.description)
    setTags(repository.tags.join(', '))
    setKind(repository.kind)
    setCopyText(repository.profile.copyIgnored.map(rule => rule.pattern).join(', '))
    const initTextValue = repository.profile.init?.command.join(' ') ?? ''
    const previewTextValue = repository.profile.preview?.command.join(' ') ?? ''
    setInitText(initTextValue)
    setInitOriginal(initTextValue)
    setPreviewText(previewTextValue)
    setPreviewOriginal(previewTextValue)
    setReadyUrl(repository.profile.preview?.readyUrl ?? '')
    setMode(discoverRepositories ? nextMode : 'manual')
    setDiscovered([])
    setDiscoveryWarnings([])
    setNotice(undefined)
  }

  const startNew = (): void => loadDraft(emptyRepository(), discoverRepositories ? 'discover' : 'manual')

  const startEdit = (repository: RepositoryRecord): void => loadDraft(repository)

  const saveDraft = (): void => {
    if (!draft) return
    if (!name.trim()) {
      setNotice({ text: t('settings.repositories.nameRequired'), error: true })
      return
    }
    if (!path.trim()) {
      setNotice({ text: t('settings.repositories.pathRequired'), error: true })
      return
    }
    if (!validRepositoryPath(path)) {
      setNotice({ text: t('settings.repositories.pathInvalid'), error: true })
      return
    }
    // Reusing the stored argv when the visible text was not edited keeps a
    // quoted or Windows-path command from being re-split by the text field.
    const init = initText === initOriginal
      ? draft.profile.init
      : commandOf(initText, draft.profile.init, 'worktree')
    const preview = previewOf(
      previewText,
      readyUrl,
      draft.profile.preview,
      previewText === previewOriginal ? draft.profile.preview?.command : undefined,
    )
    update(upsertRepository(registry, {
      ...draft,
      name: name.trim(),
      path: path.trim(),
      kind,
      description: description.trim(),
      tags: tagsOf(tags),
      profile: {
        copyIgnored: copyRules(copyText, draft.profile.copyIgnored),
        ...(init ? { init } : {}),
        ...(preview ? { preview } : {}),
      },
      updatedAt: now(),
    }))
    setDraft(undefined)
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
        setNotice({ text: t('settings.repositories.saved'), error: false })
      } else {
        setNotice({ text: t('settings.repositories.rejected'), error: true })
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
    setNotice({ text: t('settings.repositories.discarded'), error: false })
    setDraft(undefined)
  }

  const chooseDirectory = async (): Promise<void> => {
    if (!pickDirectory) return
    try {
      const selected = await pickDirectory()
      if (!selected) return
      setPath(selected)
      setName(current => current.trim() || baseName(selected))
    } catch (nextError) {
      setNotice({ text: nextError instanceof Error ? nextError.message : String(nextError), error: true })
    }
  }

  const discover = async (): Promise<void> => {
    if (!discoverRepositories) return
    let root = discoveryRoot.trim()
    if (!root && pickDirectory) {
      const selected = await pickDirectory()
      if (!selected) return
      root = selected
      setDiscoveryRoot(selected)
    }
    if (!root) {
      setNotice({ text: t('settings.repositories.discoveryRootRequired'), error: true })
      return
    }
    setDiscovering(true)
    setNotice(undefined)
    try {
      const result = await discoverRepositories(root)
      setDiscovered(result.repositories)
      setDiscoveryWarnings(result.warnings)
      setMode('discover')
    } catch (nextError) {
      setNotice({ text: nextError instanceof Error ? nextError.message : String(nextError), error: true })
    } finally {
      setDiscovering(false)
    }
  }

  const useDiscovered = (repository: RecentRepository): void => {
    setPath(repository.path)
    setName(repository.name)
    setKind('git')
    setMode('manual')
    setNotice({ text: t('settings.repositories.discoveredSelected'), error: false })
  }

  const profileSummary = (repository: RepositoryRecord): string => {
    const parts = [
      repository.profile.copyIgnored.length ? t('settings.repositories.copyCount', { count: repository.profile.copyIgnored.length }) : '',
      repository.profile.init ? t('settings.repositories.initConfigured') : '',
      repository.profile.preview ? t('settings.repositories.previewConfigured') : '',
    ].filter(Boolean)
    return parts.length ? parts.join(t('card.listSeparator')) : t('settings.repositories.noProfile')
  }

  return (
    <section style={{ ...panelStyle, display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <h4 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 650 }}>{t('settings.repositories.registryTitle')}</h4>
          <div style={{ color: theme.tertiary, fontSize: 11, lineHeight: 1.65 }}>{t('settings.repositories.registryDescription')}</div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" style={primaryButton(!writable)} disabled={!writable} onClick={startNew}>{t('settings.repositories.addRepository')}</button>
          <button type="button" style={primaryButton(!writable || !dirty || saving)} disabled={!writable || !dirty || saving} onClick={() => void persist()}>{saving ? t('settings.repositories.saving') : t('settings.repositories.save')}</button>
          <button type="button" style={actionButton(!dirty || saving)} disabled={!dirty || saving} onClick={discard}>{t('settings.repositories.discard')}</button>
        </div>
      </div>

      {error ? <div role="alert" style={{ padding: 9, borderRadius: theme.radiusSmall, background: tone(theme.error, 7), color: theme.error, fontSize: 11, lineHeight: 1.6 }}>{error}</div> : null}
      {notice?.text ? <div role={notice.error ? 'alert' : 'status'} style={{ padding: 9, borderRadius: theme.radiusSmall, background: tone(notice.error ? theme.error : theme.success, 7), color: notice.error ? theme.error : theme.success, fontSize: 11, lineHeight: 1.6 }}>{notice.text}</div> : null}
      {discoveryWarnings.length ? <div role="status" style={{ padding: 9, borderRadius: theme.radiusSmall, background: tone(theme.warning, 6), color: theme.warning, fontSize: 11, lineHeight: 1.6 }}>{discoveryWarnings.join(' · ')}</div> : null}

      {draft ? (
        <form style={{ display: 'grid', gap: 10, padding: 12, border: `1px solid ${tone(theme.business, 22)}`, borderRadius: theme.radiusMedium, background: tone(theme.business, 4) }} onSubmit={event => { event.preventDefault(); saveDraft() }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 12 }}>{registry.repositories.some(repository => repository.id === draft.id) ? t('settings.repositories.editRepository') : t('settings.repositories.newRepository')}</strong>
            {discoverRepositories ? (
              <div role="tablist" aria-label={t('settings.repositories.addMode')} style={{ display: 'inline-flex', gap: 4, padding: 3, border: `1px solid ${theme.border}`, borderRadius: theme.radiusSmall }}>
                <button type="button" role="tab" aria-selected={mode === 'discover'} style={{ ...actionButton(), minHeight: 28, border: 0, background: mode === 'discover' ? theme.button : 'transparent', color: mode === 'discover' ? theme.primaryForeground : theme.secondary }} onClick={() => setMode('discover')}>{t('settings.repositories.discover')}</button>
                <button type="button" role="tab" aria-selected={mode === 'manual'} style={{ ...actionButton(), minHeight: 28, border: 0, background: mode === 'manual' ? theme.button : 'transparent', color: mode === 'manual' ? theme.primaryForeground : theme.secondary }} onClick={() => setMode('manual')}>{t('settings.repositories.manual')}</button>
              </div>
            ) : null}
          </div>

          {mode === 'discover' && discoverRepositories ? (
            <div style={{ display: 'grid', gap: 8, padding: 10, border: `1px solid ${theme.border}`, borderRadius: theme.radiusSmall, background: theme.inset }}>
              <div style={{ fontSize: 11, lineHeight: 1.6, color: theme.tertiary }}>{t('settings.repositories.discoveryDescription')}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <input aria-label={t('settings.repositories.discoveryRoot')} style={{ ...fieldStyle(), flex: 1, minWidth: 180 }} placeholder="/Users/you/code" value={discoveryRoot} onChange={event => setDiscoveryRoot(event.currentTarget.value)} />
                {pickDirectory ? <button type="button" style={actionButton()} onClick={() => void chooseDiscoveryRoot()}>{t('settings.repositories.choose')}</button> : null}
                <button type="button" style={primaryButton(discovering)} disabled={discovering} onClick={() => void discover()}>{discovering ? t('settings.repositories.scanning') : t('settings.repositories.scan')}</button>
              </div>
              {discovered.length ? (
                <div style={{ display: 'grid', gap: 5, maxHeight: 260, overflow: 'auto' }}>
                  {discovered.map(repository => (
                    <div key={repository.path} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 8px', border: `1px solid ${theme.border}`, borderRadius: theme.radiusSmall, background: theme.input }}>
                      <div style={{ flex: 1, minWidth: 160 }}>
                        <strong style={{ fontSize: 11 }}>{repository.name}</strong>
                        <div style={{ color: theme.tertiary, fontSize: 10, wordBreak: 'break-all' }}>{repository.path}{repository.updatedAt ? ` · ${formatDate(repository.updatedAt)}` : ''}</div>
                      </div>
                      <button type="button" style={actionButton()} onClick={() => useDiscovered(repository)}>{t('settings.repositories.use')}</button>
                    </div>
                  ))}
                </div>
              ) : <div style={{ color: theme.tertiary, fontSize: 11 }}>{t('settings.repositories.noRecent')}</div>}
            </div>
          ) : null}

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)', gap: 9 }}>
            <label style={labelStyle()}>{t('settings.repositories.name')}<input aria-label={t('settings.repositories.name')} autoFocus maxLength={200} style={fieldStyle()} value={name} onChange={event => setName(event.currentTarget.value)} /></label>
            <label style={labelStyle()}>{t('settings.repositories.path')}
              <span style={{ display: 'flex', gap: 6 }}>
                <input aria-label={t('settings.repositories.path')} maxLength={4096} style={{ ...fieldStyle(), flex: 1 }} value={path} onChange={event => {
                  const next = event.currentTarget.value
                  setPath(next)
                  setName(current => current.trim() || baseName(next))
                }} />
                {pickDirectory ? <button type="button" style={actionButton()} onClick={() => void chooseDirectory()}>{t('settings.repositories.choose')}</button> : null}
              </span>
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)', gap: 9 }}>
            <label style={labelStyle()}>{t('settings.repositories.kind')}
              <select aria-label={t('settings.repositories.kind')} style={fieldStyle()} value={kind} onChange={event => setKind(event.currentTarget.value as 'git' | 'folder')}>
                <option value="git">{t('settings.repositories.kindGit')}</option>
                <option value="folder">{t('settings.repositories.kindFolder')}</option>
              </select>
            </label>
            <label style={labelStyle()}>{t('settings.repositories.tags')}<input aria-label={t('settings.repositories.tags')} maxLength={1100} style={fieldStyle()} placeholder="backend, order, java" value={tags} onChange={event => setTags(event.currentTarget.value)} /></label>
          </div>
          <label style={labelStyle()}>{t('settings.repositories.description')}<textarea aria-label={t('settings.repositories.description')} maxLength={2000} rows={2} style={fieldStyle()} placeholder={t('settings.repositories.descriptionPlaceholder')} value={description} onChange={event => setDescription(event.currentTarget.value)} /></label>
          <label style={labelStyle()}>{t('settings.repositories.copyIgnored')}<input aria-label={t('settings.repositories.copyIgnored')} maxLength={50000} style={fieldStyle()} placeholder=".env.local, config/*.local.yml" value={copyText} onChange={event => setCopyText(event.currentTarget.value)} /></label>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 9 }}>
            <label style={labelStyle()}>{t('settings.repositories.init')}<input aria-label={t('settings.repositories.init')} maxLength={25000} style={fieldStyle()} placeholder="npm ci" value={initText} onChange={event => setInitText(event.currentTarget.value)} /></label>
            <label style={labelStyle()}>{t('settings.repositories.preview')}<input aria-label={t('settings.repositories.preview')} maxLength={25000} style={fieldStyle()} placeholder="npm run dev" value={previewText} onChange={event => setPreviewText(event.currentTarget.value)} /></label>
          </div>
          <label style={labelStyle()}>{t('settings.repositories.readyUrl')}<input aria-label={t('settings.repositories.readyUrl')} maxLength={1000} style={fieldStyle()} placeholder="http://127.0.0.1:{port}/" value={readyUrl} onChange={event => setReadyUrl(event.currentTarget.value)} /></label>
          <div style={{ color: theme.tertiary, fontSize: 10, lineHeight: 1.6 }}>{t('settings.repositories.commandHint')}</div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" style={actionButton()} onClick={() => setDraft(undefined)}>{t('settings.repositories.cancel')}</button>
            <button type="submit" style={primaryButton()}>{t('settings.repositories.apply')}</button>
          </div>
        </form>
      ) : null}

      {registry.repositories.length ? (
        <div style={{ display: 'grid', gap: 8 }}>
          {registry.repositories.map(repository => (
            <div key={repository.id} style={{ display: 'grid', gap: 6, padding: 11, border: `1px solid ${theme.border}`, borderRadius: theme.radiusMedium }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13 }}>{repository.name}</strong>
                    <span style={{ borderRadius: 999, padding: '1px 6px', background: theme.hover, color: theme.tertiary, fontSize: 10 }}>{repository.kind === 'git' ? 'Git' : t('settings.repositories.kindFolder')}</span>
                    {repository.tags.slice(0, 4).map(tag => <span key={tag} style={{ borderRadius: 999, padding: '1px 6px', background: tone(theme.business, 8), color: theme.business, fontSize: 10 }}>{tag}</span>)}
                  </div>
                  <div style={{ marginTop: 3, color: theme.tertiary, fontSize: 11, wordBreak: 'break-all' }}>{repository.path}</div>
                  {repository.description ? <div style={{ marginTop: 4, color: theme.secondary, fontSize: 11, lineHeight: 1.6 }}>{repository.description}</div> : null}
                  <div style={{ marginTop: 4, color: theme.tertiary, fontSize: 10 }}>{profileSummary(repository)}</div>
                </div>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button type="button" style={actionButton(!writable)} disabled={!writable} onClick={() => startEdit(repository)}>{t('settings.repositories.edit')}</button>
                  <button type="button" style={actionButton(!writable)} disabled={!writable} onClick={() => update(removeRepository(registry, repository.id))}>{t('settings.repositories.remove')}</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : !draft ? <div style={{ padding: 11, borderRadius: theme.radiusSmall, background: theme.inset, color: theme.tertiary, fontSize: 11, lineHeight: 1.65 }}>{t('settings.repositories.empty')}</div> : null}
    </section>
  )

  async function chooseDiscoveryRoot(): Promise<void> {
    if (!pickDirectory) return
    try {
      const selected = await pickDirectory()
      if (selected) setDiscoveryRoot(selected)
    } catch (nextError) {
      setNotice({ text: nextError instanceof Error ? nextError.message : String(nextError), error: true })
    }
  }
}
