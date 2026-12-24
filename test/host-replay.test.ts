import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionDataService } from '@deepseek-ai/dsh-session-data'
import { expect, it } from 'vitest'
import { runNodeDefinition } from '../src/client/run-card.js'
import { cardRecordOf } from '../src/run-projection.js'
import { RUN_RECORD } from '../src/records.js'
import { makeRun } from './helpers.js'

it('replays the Host Session log into a card with its stage and human decision', async () => {
  // Use the actual CLI installation in compat CI; locally use the pinned host package.
  const entry = realpathSync(process.env.HELIOS_TEST_HOST_ENTRY || fileURLToPath(import.meta.url))
  const { Session, appendPluginRecord, pluginRecordOf } = createRequire(entry)('@deepseek-ai/dsh-session-store') as typeof import('@deepseek-ai/dsh-session-store')
  const { SessionId, SessionLogOffset, buildSessionHeader, checkSessionLog } = createRequire(entry)('@deepseek-ai/dsh-session') as typeof import('@deepseek-ai/dsh-session')
  const { ArraySessionData } = createRequire(entry)('@deepseek-ai/dsh-session-data') as typeof import('@deepseek-ai/dsh-session-data')
  const sessionDataService = {
    getState: () => undefined,
    getStates: () => ({ asOfSeq: -1, states: {}, meta: {} }),
    getStatesFromCache: () => undefined,
  } as unknown as SessionDataService
  const newSession = (id: ReturnType<typeof SessionId>) => {
    const header = buildSessionHeader(id)
    return Session.fromData(
      new ArraySessionData(checkSessionLog(id, header, undefined, undefined, 'detached'), sessionDataService),
      { mode: 'create' },
    )
  }
  const restoreSession = (
    id: ReturnType<typeof SessionId>,
    header: ReturnType<typeof buildSessionHeader>,
    events: readonly import('@deepseek-ai/dsh-session').SessionEvent[],
  ) => Session.fromData(
    new ArraySessionData(checkSessionLog(id, header, events, SessionLogOffset(0), 'snapshot'), sessionDataService),
    { mode: 'restore' },
  )
  const argv = process.argv
  try {
    process.argv = [process.execPath, entry]
    const { RunStore } = await import('../src/run-store.js')
    const store = new RunStore(':memory:')
    try {
      const run = makeRun({ currentStage: 'testing', status: 'waiting_approval' })
      const session = newSession(SessionId(run.sessionId))
      const agent = { session } as unknown as Agent
      store.save(agent, run)
      appendPluginRecord(session, RUN_RECORD as never, cardRecordOf(run) as never)
      run.status = 'completed'
      run.approvalHistory.push({ stage: 'testing', attempt: 1, action: 'approved', target: '@complete', outcome: 'passed', repositoryRevisions: {}, decidedAt: run.createdAt })
      store.save(agent, run)
      appendPluginRecord(session, RUN_RECORD as never, cardRecordOf(run) as never)
      // Cross the JSON persistence boundary, then replay through the client reader.
      const restored = restoreSession(session.id, session.header, JSON.parse(JSON.stringify(session.snapshotEvents())))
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
