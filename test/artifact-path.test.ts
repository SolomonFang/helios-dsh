import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeliosService } from '../src/runner.js'
import { stageArtifactPath, writeStageArtifact } from '../src/artifacts.js'
import { makeExecution, makeRun } from './helpers.js'

let root: string
let previousHome: string | undefined
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'helios-artifact-path-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = root
})
afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(root, { recursive: true, force: true })
})

describe('artifact file lookup', () => {
  it('returns only a persisted artifact owned by the caller Session', async () => {
    const run = makeRun({ currentStage: 'design' })
    run.stages.design!.history = [makeExecution(2, { output: {
      outcome: 'completed', summary: 'Ready', artifact: '# Design', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [],
    } })]
    const service = { inspectRun: vi.fn(async () => run) } as unknown as HeliosService
    const agent = { session: { id: run.sessionId } } as Agent
    const query = { runId: run.id, stage: 'design', attempt: 2 }
    await writeStageArtifact(run.id, 'design', 2, '# Design')
    await expect(HeliosService.prototype.artifactPath.call(service, agent, query)).resolves.toBe(stageArtifactPath(run.id, 'design', 2))
    await expect(HeliosService.prototype.artifactPath.call(service, { session: { id: 'other' } } as Agent, query)).rejects.toThrow('another session')
    await expect(HeliosService.prototype.artifactPath.call(service, agent, { ...query, attempt: 3 })).rejects.toThrow('No artifact')
    await writeStageArtifact(run.id, 'design', 2, '# Externally changed')
    await expect(HeliosService.prototype.artifactPath.call(service, agent, query)).rejects.toThrow('unavailable')
  })

  it('reports an unavailable file so the UI can retain its Markdown fallback', async () => {
    const run = makeRun()
    run.stages.requirements!.history = [makeExecution(1, { output: {
      outcome: 'completed', summary: 'Ready', artifact: '# Requirement', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [],
    } })]
    const service = { inspectRun: vi.fn(async () => run) } as unknown as HeliosService
    const agent = { session: { id: run.sessionId } } as Agent
    await expect(HeliosService.prototype.artifactPath.call(service, agent, { runId: run.id, stage: 'requirements', attempt: 1 })).rejects.toThrow('unavailable')
  })
})
