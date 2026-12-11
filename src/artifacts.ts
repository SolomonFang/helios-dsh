import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Full stage artifacts live outside the repository so they never pollute diffs. */
export function stageArtifactDirectory(runId: string): string {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios-artifacts', runId)
}

export function stageArtifactPath(runId: string, stageId: string, attempt: number): string {
  return join(stageArtifactDirectory(runId), `${stageId}-${attempt}.md`)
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
