import { registerSidebarDiff, SidebarDiff } from './sidebar-diff.js'
import { createElement, useCallback, useMemo, useSyncExternalStore, type ComponentProps } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ConvViewProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { runSnapshotSchema, type RunSnapshot } from '../domain.js'
import { commandWithRunId } from '../format.js'
import { activityPageSchema, type ActivityPage, type ActivityQuery } from '../activity.js'
import { pilotReportSchema, type PilotQuery, type PilotReport } from '../pilot.js'
import { effortReportSchema, type EffortQuery, type EffortReport } from '../effort.js'
import { dueReviewPageSchema, qualityReportSchema, type DueReviewPage, type QualityQuery, type QualityReport } from '../quality.js'
import { cohortResultSchema, type CohortQuery, type CohortResult, type DeletionImpact } from '../cohort.js'
import type { RecentRepository } from '../project-schema.js'
import heliosRemoteContribution from '../remote.js'
import { setActiveLocale, type HeliosTranslate } from './copy.js'
import { dictionaries, HELIOS_LOCALE } from './locales/index.js'
import { HeliosRunCard, runNodeDefinition, type RunCommandExecutor } from './run-card.js'
import { HeliosSettings, type HeliosSettingsValue } from './settings.js'
import {
  HeliosSessionInputs,
  type SessionInputsProps, type SessionStartOptionsPatch,
  type SessionStartOptionsState, type WorkspaceBranchesState,
} from './session-inputs.js'
import { ensureThemedControlStyles } from './theme.js'
import { RunCenterStore, RunCenterView, type CenterItem, type RunCenterDriver, type RunCenterQuery } from './run-center.js'
import { ArtifactOpen, sessionFileAddress, type OpenArtifact } from './artifact-open.js'

export { HeliosRunCard, HeliosRunCardContent, runNodeDefinition } from './run-card.js'
export { RunCenterHeader, RunCenterStore, RunCenterView } from './run-center.js'
export { HeliosSettings } from './settings.js'
export {
  HeliosSessionInputs,
  type SessionStartOptionsPatch, type SessionStartOptionsState,
  type WorkspaceBranchesState,
} from './session-inputs.js'

interface HeliosRemote {
  listAllRunItems(agentId: SessionId, query: RunCenterQuery | undefined): Promise<RemoteResult<CenterItem[]>>
  runCenterPage(agentId: SessionId, query: RunCenterQuery | undefined): Promise<RemoteResult<{ runs: CenterItem[]; total: number; truncated: boolean; workspaces: string[]; repositories: string[] }>>
  inspectRun(agentId: SessionId, runId: string): Promise<RemoteResult<RunSnapshot>>
  deletionImpact(agentId: SessionId, runId: string): Promise<RemoteResult<DeletionImpact>>
  activity(agentId: SessionId, query: ActivityQuery): Promise<RemoteResult<ActivityPage>>
  pilot(agentId: SessionId, query: PilotQuery): Promise<RemoteResult<PilotReport>>
  effort(agentId: SessionId, query: EffortQuery): Promise<RemoteResult<EffortReport>>
  quality(agentId: SessionId, query: QualityQuery): Promise<RemoteResult<QualityReport>>
  dueReviews(agentId: SessionId, after?: string): Promise<RemoteResult<DueReviewPage>>
  cohort(agentId: SessionId, query: CohortQuery): Promise<RemoteResult<CohortResult>>
  fileDiff(agentId: SessionId, query: { runId: string; sourcePath: string; path: string }): Promise<RemoteResult<string>>
  attentionCount(agentId: SessionId): Promise<RemoteResult<number>>
  sessionStartOptions(agentId: SessionId): Promise<RemoteResult<SessionStartOptionsState>>
  setSessionStartOptions(agentId: SessionId, patch: SessionStartOptionsPatch): Promise<RemoteResult<SessionStartOptionsState>>
  workspaceBranches(agentId: SessionId): Promise<RemoteResult<WorkspaceBranchesState>>
  discoverRepositories(query: { root: string }): Promise<RemoteResult<{ repositories: RecentRepository[]; warnings: string[] }>>
}

export const inject = ['slots', 'uiConversation', 'uiWorkspace', 'sidebarRight', 'remote', 'remote.commands', 'remote.directoryPicker', 'configForms', 'locale']

interface HeliosHeroOptionsProps {
  sessionId: string
  useSessions: (selector: (snapshot: any) => any) => any
  useSessionRetainInfo: (selector: (info: any) => any) => any
  t: HeliosTranslate
}

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value
}

export function ConfiguredRunCenter({ form, driver, ...props }: ComponentProps<typeof RunCenterView> & { form: ConfigForm<HeliosSettingsValue> }) {
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
  const getSnapshot = useCallback(() => form.getSnapshot(), [form])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const enabled = snapshot.value?.evaluationTools ?? false
  const configuredDriver = useMemo<RunCenterDriver>(() => {
    if (enabled) return driver
    const configured = { ...driver }
    delete configured.effort
    delete configured.quality
    delete configured.dueReviews
    delete configured.cohort
    delete configured.pilot
    return configured
  }, [driver, enabled])
  return createElement(RunCenterView, { ...props, driver: configuredDriver })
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
  const heliosConfigForm = ctx.configForms.get<HeliosSettingsValue>('helios')
  let heliosRemote: HeliosRemote | undefined
  ctx.inject(['remote.helios'], scope => {
    const remote = (scope.remote as unknown as { helios: HeliosRemote }).helios
    heliosRemote = remote
    const loadStartOptions = async (sessionId: string): Promise<SessionStartOptionsState> =>
      unwrap(await remote.sessionStartOptions(sessionId as SessionId))
    const saveStartOptions = async (sessionId: string, patch: SessionStartOptionsPatch): Promise<SessionStartOptionsState> =>
      unwrap(await remote.setSessionStartOptions(sessionId as SessionId, patch))
    const loadBranches = async (sessionId: string): Promise<WorkspaceBranchesState> =>
      unwrap(await remote.workspaceBranches(sessionId as SessionId))
    // The start options ride the composer tool row beside the power mode
    // selection instead of a strip above the card, so the role and branch
    // chips share that row's height and spacing.
    scope.slots.inject('conversation.input.left', () => scope.slots.register({
      name: 'conversation.input.left',
      id: 'helios-session-inputs',
      order: 10,
      locale: HELIOS_LOCALE,
    }, (props) => {
      const runtime = props as unknown as {
        sessionId?: string
        session?: { readonly id?: unknown }
        useSessions?: SessionInputsProps['useSessions']
        t?: HeliosTranslate
      }
      const sessionId = String(runtime.sessionId ?? runtime.session?.id ?? '')
      return createElement(HeliosSessionInputs, {
        sessionId,
        ...(runtime.useSessions ? { useSessions: runtime.useSessions } : {}),
        load: loadStartOptions,
        save: saveStartOptions,
        branches: loadBranches,
        t: runtime.t ?? t,
      })
    }))
  })
  const workspaceNavigation = ctx.get('uiWorkspace') as { openSession?: (sessionId: SessionId) => void } | undefined
  // The Session header's utilities slot only receives standard Session props;
  // its owner props do not include the header's `open` / `selectView` actions.
  // Navigate through the public workspace service instead of assuming those
  // private props, and keep the run center reachable through its view tab.
  const openSession = (sessionId: string): void => {
    workspaceNavigation?.openSession?.(sessionId as SessionId)
  }
  const loadFileDiff = async (sessionId: string, runId: string, sourcePath: string, path: string) => {
    if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
    return unwrap(await heliosRemote.fileDiff(sessionId as SessionId, { runId, sourcePath, path }))
  }
  const openArtifact: OpenArtifact = async (sessionId, runId, stage, attempt) => {
    const command = commandWithRunId(`/helios artifact ${stage} --path ${attempt}`, runId)
    const path = (await executeText(sessionId, command)).trim()
    if (!path || /[\r\n]/.test(path) || !(path.startsWith('/') || path.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(path))) {
      throw new Error(t('card.output.openArtifactFailed'))
    }
    ctx.sidebarRight.openResource(sessionFileAddress(sessionId, path))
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
    deletionImpact: async (sessionId, runId) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      return unwrap(await heliosRemote.deletionImpact(sessionId as SessionId, runId))
    },
    activity: async (sessionId, runId, before) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      return activityPageSchema.parse(unwrap(await heliosRemote.activity(sessionId as SessionId, { runId, before })))
    },
    effort: async (sessionId, query) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      return effortReportSchema.parse(unwrap(await heliosRemote.effort(sessionId as SessionId, query)))
    },
    quality: async (sessionId, query) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      return qualityReportSchema.parse(unwrap(await heliosRemote.quality(sessionId as SessionId, query)))
    },
    dueReviews: async (sessionId, after) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      return dueReviewPageSchema.parse(unwrap(await heliosRemote.dueReviews(sessionId as SessionId, after)))
    },
    cohort: async (sessionId, query) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      return cohortResultSchema.parse(unwrap(await heliosRemote.cohort(sessionId as SessionId, query)))
    },
    pilot: async (sessionId, query) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      return pilotReportSchema.parse(unwrap(await heliosRemote.pilot(sessionId as SessionId, query)))
    },
    query: async (sessionId, query, includeCount = true) => {
      if (!heliosRemote) throw new Error(t('center.error.remoteUnavailable'))
      const remote = heliosRemote
      const page = await remote.runCenterPage(sessionId as SessionId, query)
      if (!includeCount) return unwrap(page)
      const attentionCount = await remote.attentionCount(sessionId as SessionId)
      return { ...unwrap(page), attentionCount: unwrap(attentionCount) }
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
    ...(workspaceNavigation?.openSession ? { openSession } : {}),
  }
  const openDiff = registerSidebarDiff(ctx, runCenterDriver.inspect, loadFileDiff)
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'helios-run',
    locale: HELIOS_LOCALE,
  }, (props: unknown) => {
    const typed = props as Omit<ChatNodeViewProps<'helios-run'>, 't'> & { sessionId?: string; t: HeliosTranslate }
    return createElement(ArtifactOpen.Provider, { value: openArtifact }, createElement(SidebarDiff.Provider, { value: openDiff }, createElement(HeliosRunCard, { ...typed, execute, loadFileDiff, inspect: runCenterDriver.inspect, sessionId: typed.sessionId, t: typed.t })))
  }))
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'helios-runs',
    locale: HELIOS_LOCALE,
    label: () => t('nav.runCenter'),
  }, (props: unknown) => {
    const typed = props as ConvViewProps & PropsRenderFactories & { sessionId: string; t: HeliosTranslate }
    return createElement(ArtifactOpen.Provider, { value: openArtifact }, createElement(SidebarDiff.Provider, { value: openDiff }, createElement(ConfiguredRunCenter, { form: heliosConfigForm, sessionId: typed.sessionId, driver: runCenterDriver, store: runCenterStore, renderFactorySlot: typed.renderFactorySlot, t: typed.t })))
  }))
  ctx.effect(() => ctx.configForms.whileServed(['helios'], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'helios',
    order: 50,
    locale: HELIOS_LOCALE,
    label: () => t('nav.settings'),
  }, (props: PropsRuntime<'settings.section'> & { t: HeliosTranslate }) => createElement(HeliosSettings, { form: heliosConfigForm, t: props.t, pickDirectory, discoverRepositories })))), 'helios: settings')
}
