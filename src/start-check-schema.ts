import { z } from 'zod'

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
}).strict()
export type WorkspaceBranchesState = z.infer<typeof workspaceBranchesSchema>
