import type { Context } from '@deepseek-ai/cordis'
import type { ReactElement } from 'react'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { RecentRepository } from '../project-schema.js'

/** Translate function injected by the DSH locale-aware slot renderer. */
export type Translate = (key: string, params?: Record<string, unknown>) => string

export declare const inject: string[]

/** Client entry: registers dictionaries, mounts the Remote contribution and every Helios slot. */
export declare function apply(ctx: Context): void

/** Conversation card rendered for `plugin:helios/run` records. */
export declare function HeliosRunCard(props: ChatNodeViewProps<'helios-run'> & {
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
  t: Translate
}): ReactElement | null

/** Values rendered by the Helios settings section; matches the Host Config form. */
export interface HeliosSettingsValue {
  autoDispatch: boolean
  language: 'auto' | 'zh' | 'en'
  defaultRole?: 'frontend' | 'backend' | 'fullstack' | ''
  worktreeIsolation: boolean
  requireWorktreeIsolation: boolean
  maxConcurrentRuns: number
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

/** Role and base-branch controls rendered in the composer tool row for Helios sessions. */
export declare function HeliosSessionInputs(props: {
  sessionId: string
  useSessions?: unknown
  load: (sessionId: string) => Promise<SessionStartOptionsState>
  save: (sessionId: string, patch: SessionStartOptionsPatch) => Promise<SessionStartOptionsState>
  branches: (sessionId: string) => Promise<{ currentBranch: string | null; branches: string[] }>
  t: Translate
}): ReactElement | null

/** Waiting-count badge rendered before the composer model selector for Helios sessions. */
export declare function HeliosAttentionBadge(props: {
  sessionId: string
  useSessions?: unknown
  attentionCount: (sessionId: string) => Promise<number>
  t: Translate
}): ReactElement | null
