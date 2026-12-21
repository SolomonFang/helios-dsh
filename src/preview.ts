import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import type { RepositoryPreview, RepositoryRecord } from './project-schema.js'
import { runGitResult } from './git.js'

export type PreviewStatus = 'starting' | 'running' | 'stopped' | 'exited' | 'failed'

export interface PreviewSnapshot {
  id: string
  repositoryId: string
  repositoryPath: string
  command: string[]
  url?: string
  port?: number
  pid?: number
  status: PreviewStatus
  startedAt: string
  endedAt?: string
  exitCode?: number
  commit?: string
  logs: string
  warning?: string
  error?: string
}

interface PreviewEntry {
  snapshot: PreviewSnapshot
  child: ChildProcess
  lines: string[]
  stopping: boolean
  redactions: string[]
}

const maxLogLines = 120
const maxLogChars = 20_000

function now(): string {
  return new Date().toISOString()
}

function appendLog(entry: PreviewEntry, chunk: Buffer | string): void {
  let text = String(chunk)
  for (const value of entry.redactions) text = text.replaceAll(value, '***')
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue
    entry.lines.push(line)
  }
  if (entry.lines.length > maxLogLines) entry.lines.splice(0, entry.lines.length - maxLogLines)
  const joined = entry.lines.join('\n')
  entry.snapshot.logs = joined.length > maxLogChars ? joined.slice(-maxLogChars) : joined
}

function secretValues(env: Record<string, string> | undefined): string[] {
  if (!env) return []
  return Object.entries(env)
    .filter(([key, value]) => /(?:token|secret|password|passwd|credential|api[_-]?key|private[_-]?key)/i.test(key) && value.length >= 4)
    .map(([, value]) => value)
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function commandFor(spec: RepositoryPreview): { file: string; args: string[] } {
  const [file, ...args] = spec.command
  if (!file) throw new Error('预览命令不能为空。')
  if (!spec.shell) return { file, args }
  if (process.platform === 'win32') return { file: 'cmd.exe', args: ['/d', '/s', '/c', spec.command.join(' ')] }
  return { file: '/bin/sh', args: ['-c', spec.command.join(' ')] }
}

function expandReadyUrl(spec: RepositoryPreview, port: number): string | undefined {
  if (!spec.readyUrl) return undefined
  return spec.readyUrl.replaceAll('{port}', String(port))
}

async function probe(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2500) })
    return response.status < 500
  } catch {
    return false
  }
}

export class PreviewManager {
  private readonly entries = new Map<string, PreviewEntry>()

  list(repositoryId?: string): PreviewSnapshot[] {
    return [...this.entries.values()]
      .filter(entry => !repositoryId || entry.snapshot.repositoryId === repositoryId)
      .map(entry => ({ ...entry.snapshot }))
  }

  async start(repository: RepositoryRecord): Promise<PreviewSnapshot> {
    const existing = [...this.entries.values()].find(entry => entry.snapshot.repositoryId === repository.id)
    if (existing) {
      this.stop(existing.snapshot.id)
      this.entries.delete(existing.snapshot.id)
    }

    const spec = repository.profile.preview
    if (!spec) throw new Error(`仓库没有配置预览命令：${repository.name}`)
    const port = await freePort()
    const url = expandReadyUrl(spec, port)
    const { file, args } = commandFor(spec)
    const id = `preview-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const startedAt = now()
    const child = spawn(file, args, {
      cwd: repository.path,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ...(spec.env ?? {}) },
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const entry: PreviewEntry = {
      child,
      lines: [],
      stopping: false,
      redactions: secretValues(spec.env),
      snapshot: {
        id,
        repositoryId: repository.id,
        repositoryPath: repository.path,
        command: [...spec.command],
        ...(url ? { url } : {}),
        port,
        ...(child.pid ? { pid: child.pid } : {}),
        status: 'starting',
        startedAt,
        logs: '',
        ...(spec.cwd === 'worktree'
          ? { warning: '预览命令在注册仓库源路径启动；cwd=worktree 不适用于独立预览。' }
          : {}),
      },
    }
    this.entries.set(id, entry)
    child.stdout?.on('data', chunk => appendLog(entry, chunk))
    child.stderr?.on('data', chunk => appendLog(entry, chunk))
    child.on('error', error => {
      entry.snapshot.status = 'failed'
      entry.snapshot.error = error.message
      entry.snapshot.endedAt = now()
      appendLog(entry, error.message)
    })
    child.on('exit', (code, signal) => {
      entry.snapshot.status = entry.stopping ? 'stopped' : code === 0 ? 'exited' : 'failed'
      entry.snapshot.endedAt = now()
      if (code !== null) entry.snapshot.exitCode = code
      if (signal) appendLog(entry, `process exited with signal ${signal}`)
    })
    child.unref()

    const revision = await runGitResult(repository.path, ['rev-parse', 'HEAD'])
    if (revision.ok && revision.stdout.trim()) entry.snapshot.commit = revision.stdout.trim()

    if (child.pid === undefined) {
      this.entries.delete(id)
      throw new Error(`预览命令没有启动：${repository.name}`)
    }
    if (url) {
      const deadline = Date.now() + spec.readyTimeoutMs
      while (Date.now() < deadline) {
        if (entry.snapshot.status === 'failed' || entry.snapshot.status === 'exited') {
          throw new Error(`预览进程在就绪前退出：${repository.name}\n${entry.snapshot.logs.slice(-3000)}`)
        }
        if (await probe(url)) {
          entry.snapshot.status = 'running'
          return { ...entry.snapshot }
        }
        await delay(500)
      }
      entry.snapshot.status = 'running'
      entry.snapshot.warning = `就绪探测在 ${spec.readyTimeoutMs}ms 内没有通过；进程仍在运行。`
      return { ...entry.snapshot }
    }

    await delay(1000)
    if (entry.snapshot.status === 'starting') entry.snapshot.status = 'running'
    return { ...entry.snapshot }
  }

  stop(id: string): PreviewSnapshot | undefined {
    const entry = this.entries.get(id)
    if (!entry) return undefined
    entry.stopping = true
    const pid = entry.snapshot.pid
    if (pid && (entry.snapshot.status === 'starting' || entry.snapshot.status === 'running')) {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
      } else {
        try {
          process.kill(-pid, 'SIGTERM')
        } catch {
          try { process.kill(pid, 'SIGTERM') } catch {}
        }
        const timer = setTimeout(() => {
          try { process.kill(-pid, 'SIGKILL') } catch {
            try { process.kill(pid, 'SIGKILL') } catch {}
          }
        }, 3000)
        timer.unref()
      }
    }
    entry.snapshot.status = 'stopped'
    entry.snapshot.endedAt = now()
    return { ...entry.snapshot }
  }

  stopAll(): void {
    for (const id of [...this.entries.keys()]) this.stop(id)
  }

}
