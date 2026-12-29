import type { Context } from '@deepseek-ai/cordis'
import type { ReactElement } from 'react'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'helios-run': unknown
  }
}

/** Public repository discovery result used by the settings editor. */
export interface RecentRepository {
  name: string
  path: string
  primary: boolean
  updatedAt?: string
}

/** Translate function injected by the DSH locale-aware slot renderer. */
export type Translate = (key: string, params?: Record<string, unknown>) => string

export declare const inject: string[]

/** Client entry: registers dictionaries, mounts the Remote contribution and every Helios slot. */
export declare function apply(ctx: Context): void

/** Conversation card for legacy run records and public start tool/command results. */
export declare function HeliosRunCard(props: Omit<ChatNodeViewProps<'helios-run'>, 't'> & {
  execute: (sessionId: string, command: string) => Promise<void>
  loadFileDiff?: ((sessionId: string, runId: string, sourcePath: string, path: string) => Promise<string>) | undefined
  t: Translate
}): ReactElement | null

/** Card body without the chat-node wrapper; the run center reuses it for its dialog. */
export declare function HeliosRunCardContent(props: {
  run: unknown
  execute: (sessionId: string, command: string) => Promise<void>
  loadFileDiff?: ((sessionId: string, runId: string, sourcePath: string, path: string) => Promise<string>) | undefined
  initialFeedback?: string | undefined
  onFeedbackChange?: ((value: string) => void) | undefined
  refreshPending?: boolean | undefined
  renderFactorySlot?: RenderFactorySlot | undefined
  t: Translate
}): ReactElement | null

export declare const runNodeDefinition: ConversationNodeDefinition<unknown>

/** Attention count shared by the run-center header and view. */
export declare class RunCenterStore {
  getSnapshot(): number
  setCount(count: number): void
  subscribe(listener: () => void): () => void
}

export declare function RunCenterHeader(props: {
  sessionId: string
  driver: unknown
  store: RunCenterStore
  t: Translate
  onOpen: () => void
}): ReactElement | null

export declare function RunCenterView(props: {
  sessionId: string
  driver: unknown
  store: RunCenterStore
  renderFactorySlot?: RenderFactorySlot | undefined
  t: Translate
}): ReactElement | null

/** Values rendered by the Helios settings section; matches the Host Config form. */
export interface HeliosSettingsValue {
  autoDispatch: boolean
  evaluationTools?: boolean
  language: 'auto' | 'zh' | 'en'
  defaultRole?: 'frontend' | 'backend' | 'fullstack' | ''
  worktreeIsolation: boolean
  requireWorktreeIsolation: boolean
  maxConcurrentRuns: number
  maxConcurrentRunsPerWorkspace?: number
  maxConcurrentIntegrations?: number
  maxConcurrentBootstraps?: number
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

export declare function HeliosSettings(props: {
  form: ConfigForm<HeliosSettingsValue>
  t: Translate
  pickDirectory?: (() => Promise<string | null>) | undefined
  discoverRepositories?: ((root: string) => Promise<{ repositories: RecentRepository[]; warnings: string[] }>) | undefined
}): ReactElement | null

/** Session start options persisted by the Host; role falls back to defaultRole when null. */
export interface SessionStartOptionsState {
  role: 'frontend' | 'backend' | 'fullstack' | null
  baseBranch: string | null
  defaultRole: 'frontend' | 'backend' | 'fullstack' | null
}

export interface SessionStartOptionsPatch {
  role?: 'frontend' | 'backend' | 'fullstack' | null
  baseBranch?: string | null
}

export interface WorkspaceDiagnostics {
  node: string
  dshRemote: 'ready'
  sandbox: 'unverified'
  untrustedCount: number
  integrations: Array<{
    id: 'requirementCard' | 'requirementsPackage' | 'externalFacts' | 'interfacePublish'
    state: 'disabled' | 'configured' | 'preview' | 'review' | 'invalid'
  }>
}

export interface WorkspaceBranchesState {
  workspace: string
  repository: string | null
  currentBranch: string | null
  branches: string[]
  truncated: boolean
  checkedBranch: string | null
  baseline: 'unknown' | 'missing' | 'verified' | 'mismatch'
  isolation: 'off' | 'optional' | 'required'
  configuration: 'valid' | 'review' | 'invalid'
  diagnostics?: WorkspaceDiagnostics
}

/** Role and base-branch controls rendered in the composer tool row for Helios sessions. */
export declare function HeliosSessionInputs(props: {
  sessionId: string
  useSessions?: unknown
  load: (sessionId: string) => Promise<SessionStartOptionsState>
  save: (sessionId: string, patch: SessionStartOptionsPatch) => Promise<SessionStartOptionsState>
  branches: (sessionId: string) => Promise<WorkspaceBranchesState>
  t: Translate
}): ReactElement | null
