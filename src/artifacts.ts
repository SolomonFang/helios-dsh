import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { RunSnapshot } from './domain.js'

/** Full stage artifacts live outside the repository so they never pollute diffs. */
export function stageArtifactDirectory(runId: string): string {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios-artifacts', runId)
}

export function stageArtifactPath(runId: string, stageId: string, attempt: number): string {
  return join(stageArtifactDirectory(runId), `${stageId}-${attempt}.md`)
}

export function stageContextArtifactPath(runId: string): string {
  return join(stageArtifactDirectory(runId), 'requirement-context.md')
}

export function runContextText(run: RunSnapshot): string {
  return [
    `# Original task\n\n${run.task}`,
    run.externalContext ? `# External facts\n\n${run.externalContext.text}` : '',
    run.spec?.content ? `# PRD\n\n${run.spec.content}` : '',
    run.spec?.interfaceContent ? `# Interface design\n\n${run.spec.interfaceContent}` : '',
  ].filter(Boolean).join('\n\n---\n\n')
}

export async function writeRunContextArtifact(run: RunSnapshot): Promise<string | undefined> {
  const path = stageContextArtifactPath(run.id)
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, runContextText(run), { mode: 0o600 })
    return path
  } catch {
    return undefined
  }
}

export async function writeStageArtifact(runId: string, stageId: string, attempt: number, artifact: string, suffix = ''): Promise<string | undefined> {
  const path = suffix
    ? join(stageArtifactDirectory(runId), `${stageId}-${attempt}${suffix}.md`)
    : stageArtifactPath(runId, stageId, attempt)
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, artifact, { mode: 0o600 })
    return path
  } catch {
    return undefined
  }
}
