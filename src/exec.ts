import { execFile } from 'node:child_process'

export interface ProcessOutcome {
  ok: boolean
  code: number
  stdout: string
  stderr: string
  error?: string
}

/** Run a child process without throwing; callers decide how to report failures. */
export function runProcess(command: string, args: string[], timeoutMs: number): Promise<ProcessOutcome> {
  return new Promise(resolvePromise => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const failure = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean }
        const timedOut = Boolean(failure.killed) || failure.code === 'ETIMEDOUT'
        resolvePromise({
          ok: false,
          code: typeof failure.code === 'number' ? failure.code : 1,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          error: timedOut ? 'timed out' : failure.message,
        })
        return
      }
      resolvePromise({ ok: true, code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}
