import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { RunStore } from '../src/run-store.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('repository write locks', () => {
  it('rejects live owners, reclaims dead owners and refuses to close with active writes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'helios-repository-locks-'))
    directories.push(directory)
    const file = join(directory, 'runs.sqlite')
    const first = new RunStore(file, 'one')
    const second = new RunStore(file, 'two')
    const lock = first.acquireRepositoryLocks('run-one', ['/repo/.git'])
    expect(() => second.acquireRepositoryLocks('run-two', ['/repo/.git'])).toThrow('REPOSITORY_BUSY')
    expect(() => second.close()).toThrow('repository write is still active')
    first.releaseRepositoryLocks(lock)
    const next = second.acquireRepositoryLocks('run-two', ['/repo/.git'])
    second.releaseRepositoryLocks(next)
    second.releaseRepositoryLocks(next)
    second.close()
    const stale = first.acquireRepositoryLocks('run-one', ['/repo/.git'])
    const database = new DatabaseSync(file)
    database.prepare('UPDATE git_repository_locks SET owner_pid = ?').run(99999999)
    database.close()
    const recovered = first.acquireRepositoryLocks('run-one', ['/repo/.git'])
    expect(recovered.token).not.toBe(stale.token)
    first.releaseRepositoryLocks(recovered)
    first.close()
  })

  it('reclaims dead lock rows during close', () => {
    const directory = mkdtempSync(join(tmpdir(), 'helios-repository-lock-close-'))
    directories.push(directory)
    const file = join(directory, 'runs.sqlite')
    const store = new RunStore(file, 'one')
    const lock = store.acquireRepositoryLocks('run-one', ['/repo/.git'])
    const database = new DatabaseSync(file)
    database.prepare('UPDATE git_repository_locks SET owner_pid = ?').run(99999999)
    database.close()
    expect(() => store.close()).not.toThrow()
    const next = new RunStore(file, 'two')
    const acquired = next.acquireRepositoryLocks('run-two', ['/repo/.git'])
    next.releaseRepositoryLocks(acquired)
    next.close()
    expect(lock.token).toBeTruthy()
  })
})
