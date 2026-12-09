import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { expect, it } from 'vitest'
import { runNodeDefinition } from '../src/client/run-card.js'
import { RUN_RECORD } from '../src/records.js'
import { makeRun } from './helpers.js'

it('replays the Host Session log into a card with its stage and human decision', async () => {
  // Use the actual CLI installation in compat CI; locally use the pinned host package.
  const entry = realpathSync(process.env.HELIOS_TEST_HOST_ENTRY || fileURLToPath(import.meta.url))
  const { Session, SessionId, pluginRecordOf } = createRequire(entry)('@deepseek-ai/dsh-session') as typeof import('@deepseek-ai/dsh-session')
  const argv = process.argv
  try {
    process.argv = [process.execPath, entry]
    const { RunStore } = await import('../src/run-store.js')
    const store = new RunStore(':memory:')
    try {
      const run = makeRun({ currentStage: 'testing', status: 'waiting_approval' })
      const session = Session.create(SessionId(run.sessionId))
      const agent = { session } as Agent
      store.save(agent, run)
      run.status = 'completed'
      run.approvalHistory.push({ stage: 'testing', attempt: 1, action: 'approved', target: '@complete', outcome: 'passed', repositoryRevisions: {}, decidedAt: run.createdAt })
      store.save(agent, run)
      // Cross the JSON persistence boundary, then replay through the client reader.
      const restored = Session.create(session.id, JSON.parse(JSON.stringify(session.snapshotEvents())), session.header)
      const records = restored.snapshotEvents().filter(event => pluginRecordOf(event)?.type === RUN_RECORD)
      expect(records).toHaveLength(2)
      const [first, last] = records
      expect(runNodeDefinition.match(first!)).toEqual({ id: run.id, role: 'start' })
      expect(runNodeDefinition.start({} as never, { event: first } as never, {} as never)).toMatchObject({ status: 'waiting_approval', currentStage: 'testing' })
      expect(runNodeDefinition.update({} as never, { event: last } as never)).toMatchObject({ status: 'completed', currentStage: 'testing', approvalHistory: run.approvalHistory })
    } finally {
      store.close()
    }
  } finally {
    process.argv = argv
  }
})
