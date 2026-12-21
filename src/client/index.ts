import { registerSidebarDiff, SidebarDiff } from './sidebar-diff.js'
import { createElement, useEffect } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { runSnapshotSchema, type DeliveryMode, type RunSnapshot } from '../domain.js'
import type { RecentRepository } from '../project-schema.js'
import heliosRemoteContribution from '../remote.js'
import { setActiveLocale, type HeliosTranslate } from './copy.js'
import { dictionaries, HELIOS_LOCALE } from './locales/index.js'
import { HeliosRunCard, runNodeDefinition, type RunCommandExecutor } from './run-card.js'
import { HeliosSettings, type HeliosSettingsValue } from './settings.js'
import { HeliosSessionMode, type SessionDeliveryModeState } from './session-mode.js'
import { ensureThemedControlStyles } from './theme.js'
import { RunCenterHeader, RunCenterStore, RunCenterView, type CenterItem, type RunCenterDriver, type RunCenterQuery } from './run-center.js'

export { HeliosRunCard, HeliosRunCardContent, runNodeDefinition } from './run-card.js'
export { RunCenterHeader, RunCenterStore, RunCenterView } from './run-center.js'
export { HeliosSettings } from './settings.js'
export { HeliosSessionMode, type SessionDeliveryModeState } from './session-mode.js'

interface HeliosRemote {
  listAllRunItems(agentId: SessionId, query: RunCenterQuery | undefined): Promise<RemoteResult<CenterItem[]>>
  inspectRun(agentId: SessionId, runId: string): Promise<RemoteResult<RunSnapshot>>
  fileDiff(agentId: SessionId, query: { runId: string; sourcePath: string; path: string }): Promise<RemoteResult<string>>
  attentionCount(agentId: SessionId): Promise<RemoteResult<number>>
  sessionDeliveryMode(agentId: SessionId): Promise<RemoteResult<SessionDeliveryModeState>>
  setSessionDeliveryMode(agentId: SessionId, mode: DeliveryMode | null): Promise<RemoteResult<SessionDeliveryModeState>>
  discoverRepositories(query: { root: string }): Promise<RemoteResult<{ repositories: RecentRepository[]; warnings: string[] }>>
}

export const inject = ['slots', 'uiConversation', 'remote', 'remote.commands', 'remote.directoryPicker', 'configForms', 'locale']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(HELIOS_LOCALE, dictionaries), 'helios: dictionaries')
  const t: HeliosTranslate = ctx.locale.bind(HELIOS_LOCALE)
  setActiveLocale(ctx.locale.getSnapshot().active)
  ctx.effect(() => ctx.locale.subscribe(() => setActiveLocale(ctx.locale.getSnapshot().active)), 'helios: locale tracking')
  // A rejected Remote contribution must not take the run card and settings down
  // with it: the card replays session records and works without the Remote API.
  ctx.effect(() => {
    try {
      const mounted = ctx.remote.$mount(heliosRemoteContribution)
      if (mounted && typeof (mounted as Promise<unknown>).catch === 'function') {
        void (mounted as Promise<unknown>).catch(error => console.error('Helios remote mount failed:', error))
      }
      return mounted
    } catch (error) {
      console.error('Helios remote mount failed:', error)
      return () => {}
    }
  }, 'helios: remote API')
  ctx.effect(() => ensureThemedControlStyles(), 'helios: themed control styles')
  ctx.uiConversation.events.register(runNodeDefinition)
  const executeText = async (sessionId: string, command: string): Promise<string> => {
    const result = await ctx.remote.commands.execute(sessionId as SessionId, command, [])
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
    if (!result.value) throw new Error(t('center.error.commandRejected'))
    if (result.value.result.kind === 'error') throw new Error(result.value.result.text)
    return result.value.result.text
  }
  const execute: RunCommandExecutor = async (sessionId, command) => {
    await executeText(sessionId, command)
  }
  const runCenterStore = new RunCenterStore()
  let heliosRemote: HeliosRemote | undefined
  ctx.inject(['remote.helios'], scope => {
    const remote = (scope.remote as unknown as { helios: HeliosRemote }).helios
    heliosRemote = remote
    const loadSessionMode = async (sessionId: string): Promise<SessionDeliveryModeState> =>
      unwrap(await remote.sessionDeliveryMode(sessionId as SessionId))
    const saveSessionMode = async (sessionId: string, mode: DeliveryMode | null): Promise<SessionDeliveryModeState> =>
      unwrap(await remote.setSessionDeliveryMode(sessionId as SessionId, mode))
    const settingsForm = ctx.configForms.get<HeliosSettingsValue>('helios')
    const subscribeDefaultMode = (listener: () => void): (() => void) => settingsForm.subscribe(listener)
    const readDefaultMode = (): DeliveryMode | undefined => {
      const snapshot = settingsForm.getSnapshot()
      return snapshot.status === 'ready' && snapshot.value ? snapshot.value.defaultMode : undefined
    }
    scope.slots.inject('conversation.hero.options', () => scope.slots.register({
      name: 'conversation.hero.options',
      id: 'helios-delivery-mode',
      order: 10,
      locale: HELIOS_LOCALE,
    }, props => createElement(HeliosSessionMode, {
      ...props,
      load: loadSessionMode,
      save: saveSessionMode,
      subscribeDefaultMode,
      readDefaultMode,
    })))
  })
  let navigation: { sessionId: string; open: (sessionId: SessionId) => void; selectView: (view: string) => void } | undefined
  let pendingChatSession = ''
  const openSession = (sessionId: string) => {
    const current = navigation
    if (!current) return
    if (current.sessionId === sessionId) {
      current.selectView('chat')
      return
    }
    pendingChatSession = sessionId
    current.open(sessionId as SessionId)
  }
  const RunCenterHeaderEntry = (props: {
    sessionId: string
    open: (sessionId: SessionId) => void
    selectView: (view: string) => void
    t: HeliosTranslate
  }) => {
    const { sessionId, open, selectView } = props
    useEffect(() => {
      navigation = { sessionId, open, selectView }
      if (pendingChatSession === sessionId) {
        pendingChatSession = ''
        selectView('chat')
      }
      return () => {
        if (navigation?.sessionId === sessionId) navigation = undefined
      }
    }, [sessionId, open, selectView])
    return createElement(RunCenterHeader, { sessionId, driver: runCenterDriver, store: runCenterStore, t: props.t, onOpen: () => selectView('helios-runs') })
  }
  const loadFileDiff = async (sessionId: string, runId: string, sourcePath: string, path: string) => {
    if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
    return unwrap(await heliosRemote.fileDiff(sessionId as SessionId, { runId, sourcePath, path }))
  }
  const directoryPicker = (ctx.remote as unknown as {
    directoryPicker?: {
      pick?: () => Promise<unknown>
      list?: (path: string) => Promise<unknown>
    }
  }).directoryPicker
  const pickDirectory = async (): Promise<string | null> => {
    const picker = directoryPicker
    if (!picker?.pick) return null
    const result = await picker.pick()
    if (typeof result === 'string') return result
    if (result && typeof result === 'object' && 'ok' in result) {
      const remoteResult = result as { ok: boolean; value?: unknown }
      return remoteResult.ok && typeof remoteResult.value === 'string' ? remoteResult.value : null
    }
    return null
  }
  const listDirectory = async (path: string): Promise<Array<{ name: string; path: string; hidden: boolean }>> => {
    const result = directoryPicker?.list ? await directoryPicker.list(path) : null
    if (result && typeof result === 'object' && 'ok' in result) {
      const remoteResult = result as { ok: boolean; value?: { entries?: Array<{ name: string; path: string; hidden: boolean }> } }
      return remoteResult.ok && Array.isArray(remoteResult.value?.entries) ? remoteResult.value.entries : []
    }
    const value = result as { entries?: Array<{ name: string; path: string; hidden: boolean }> } | null
    return Array.isArray(value?.entries) ? value.entries : []
  }
  const pathBase = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
  const discoverDirectories = async (root: string): Promise<RecentRepository[]> => {
    const repositories: RecentRepository[] = []
    const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }]
    const seen = new Set<string>()
    const skipped = new Set(['.git', '.hg', '.svn', '.cache', '.next', '.nuxt', '.turbo', '.venv', 'node_modules', 'dist', 'build', 'out', 'target', 'coverage', 'vendor'])
    while (queue.length && repositories.length < 200) {
      const item = queue.shift()!
      if (seen.has(item.path)) continue
      seen.add(item.path)
      let entries: Array<{ name: string; path: string; hidden: boolean }>
      try {
        entries = await listDirectory(item.path)
      } catch {
        continue
      }
      if (entries.some(entry => entry.name === '.git')) {
        repositories.push({ name: pathBase(item.path), path: item.path, primary: false })
        continue
      }
      if (item.depth >= 5) continue
      for (const entry of entries) {
        if (entry.hidden && entry.name !== '.config') continue
        if (skipped.has(entry.name)) continue
        queue.push({ path: entry.path, depth: item.depth + 1 })
      }
    }
    return repositories.sort((left, right) => left.path.localeCompare(right.path))
  }
  const discoverRepositories = async (root: string): Promise<{ repositories: RecentRepository[]; warnings: string[] }> => {
    if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
    try {
      return unwrap(await heliosRemote.discoverRepositories({ root }))
    } catch (error) {
      return {
        repositories: await discoverDirectories(root),
        warnings: [t('settings.repositories.discoveryFallback', {
          reason: error instanceof Error ? error.message : String(error),
        })],
      }
    }
  }
  const runCenterDriver: RunCenterDriver = {
    execute: executeText,
    loadFileDiff,
    query: async (sessionId, query, includeCount = true) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      const remote = heliosRemote
      const runs = await remote.listAllRunItems(sessionId as SessionId, query)
      if (!includeCount) return { runs: unwrap(runs) }
      const attentionCount = await remote.attentionCount(sessionId as SessionId)
      return { runs: unwrap(runs), attentionCount: unwrap(attentionCount) }
    },
    attentionCount: async (sessionId) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      return unwrap(await heliosRemote.attentionCount(sessionId as SessionId))
    },
    inspect: async (sessionId, runId) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      const remote = heliosRemote
      return runSnapshotSchema.parse(unwrap(await remote.inspectRun(sessionId as SessionId, runId)))
    },
    openSession,
  }
  const openDiff = registerSidebarDiff(ctx, runCenterDriver.inspect, loadFileDiff)
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'helios-run',
    locale: HELIOS_LOCALE,
  }, props => createElement(SidebarDiff.Provider, { value: openDiff }, createElement(HeliosRunCard, { ...props, execute, loadFileDiff }))))
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'helios-runs',
    locale: HELIOS_LOCALE,
    label: () => t('nav.runCenter'),
  }, props => createElement(SidebarDiff.Provider, { value: openDiff }, createElement(RunCenterView, { sessionId: props.sessionId, driver: runCenterDriver, store: runCenterStore, t: props.t }))))
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities',
    id: 'helios-run-center',
    locale: HELIOS_LOCALE,
  }, props => createElement(RunCenterHeaderEntry, props)))
  ctx.effect(() => ctx.configForms.whileServed(['helios'], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'helios',
    order: 50,
    locale: HELIOS_LOCALE,
    label: () => t('nav.settings'),
  }, props => createElement(HeliosSettings, { form: ctx.configForms.get<HeliosSettingsValue>('helios'), t: props.t, pickDirectory, discoverRepositories })))), 'helios: settings')
}
