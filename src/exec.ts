import { execFile } from 'node:child_process'
import { redactSecrets } from './redact.js'

export interface ProcessOutcome {
  ok: boolean
  code: number
  stdout: string
  stderr: string
  error?: string
}

/** Run a child process without throwing; callers decide how to report failures. */
export function runProcess(command: string, args: string[], timeoutMs: number, cwd?: string): Promise<ProcessOutcome> {
  return new Promise(resolvePromise => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...(cwd ? { cwd } : {}) }, (error, stdout, stderr) => {
      if (error) {
        const failure = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean }
        const timedOut = Boolean(failure.killed) || failure.code === 'ETIMEDOUT'
        resolvePromise({
          ok: false,
          code: typeof failure.code === 'number' ? failure.code : 1,
          stdout: redactSecrets(String(stdout ?? '')),
          stderr: redactSecrets(String(stderr ?? '')),
          error: timedOut ? 'timed out' : redactSecrets(failure.message),
        })
        return
      }
      resolvePromise({ ok: true, code: 0, stdout: redactSecrets(String(stdout ?? '')), stderr: redactSecrets(String(stderr ?? '')) })
    })
  })
}
