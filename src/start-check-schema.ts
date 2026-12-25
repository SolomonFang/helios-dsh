import { z } from 'zod'

export const workspaceDiagnosticsSchema = z.object({
  node: z.string(),
  dshRemote: z.literal('ready'),
  sandbox: z.literal('unverified'),
  untrustedCount: z.number().int().nonnegative(),
  integrations: z.array(z.object({
    id: z.enum(['requirementCard', 'requirementsPackage', 'externalFacts', 'interfacePublish']),
    state: z.enum(['disabled', 'configured', 'preview', 'review', 'invalid']),
  }).strict()).max(4),
}).strict()
export type WorkspaceDiagnostics = z.infer<typeof workspaceDiagnosticsSchema>

export const workspaceBranchesSchema = z.object({
  workspace: z.string(),
  repository: z.string().nullable(),
  currentBranch: z.string().nullable(),
  branches: z.array(z.string()).max(501),
  truncated: z.boolean(),
  checkedBranch: z.string().nullable(),
  baseline: z.enum(['unknown', 'missing', 'verified', 'mismatch']),
  isolation: z.enum(['off', 'optional', 'required']),
  configuration: z.enum(['valid', 'review', 'invalid']),
  diagnostics: workspaceDiagnosticsSchema.optional(),
}).strict()
export type WorkspaceBranchesState = z.infer<typeof workspaceBranchesSchema>
