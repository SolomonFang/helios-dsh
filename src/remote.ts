import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

const agentId = () => z.string()
const query = () => z.object({
  status: z.enum(['queued', 'running', 'waiting_approval', 'paused', 'completed', 'cancelled', 'failed']).optional(),
  workspace: z.string().optional(),
  repository: z.string().optional(),
  mode: z.enum(['fast', 'standard', 'strict']).optional(),
  attention: z.boolean().optional(),
}).optional()
const runId = () => z.string()
const runItems = () => z.array(z.any())
const run = () => z.any()
const count = () => z.number()

export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: 'helios-dsh',
  methods: {
    'helios/listAllRunItems': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query',
          source: 'json',
          acceptsUndefined: true,
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#RunQuery', create: query },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#RunQuery', create: query },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#RunCenterItem[]', create: runItems },
    },
    'helios/inspectRun': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'runId',
          source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#RunId', create: runId },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#RunId', create: runId },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#RunSnapshot', create: run },
    },
    'helios/attentionCount': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#AttentionCount', create: count },
    },
  },
}, z)

export default TYPERT_REMOTE
