import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitEnv, runGit, runGitResult } from '../src/git.js'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'helios-git-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('gitEnv', () => {
  it('sanitizes repository redirects and disables prompts/optional locks', () => {
    const previous = {
      GIT_DIR: process.env.GIT_DIR,
      GIT_WORK_TREE: process.env.GIT_WORK_TREE,
      GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
      GIT_COMMON_DIR: process.env.GIT_COMMON_DIR,
    }
    process.env.GIT_DIR = '/tmp/other'
    process.env.GIT_WORK_TREE = '/tmp/other-worktree'
    process.env.GIT_INDEX_FILE = '/tmp/index'
    process.env.GIT_COMMON_DIR = '/tmp/common'
    try {
      const env = gitEnv()
      expect(env.GIT_DIR).toBeUndefined()
      expect(env.GIT_WORK_TREE).toBeUndefined()
      expect(env.GIT_INDEX_FILE).toBeUndefined()
      expect(env.GIT_COMMON_DIR).toBeUndefined()
      expect(env.GIT_TERMINAL_PROMPT).toBe('0')
      expect(env.GIT_OPTIONAL_LOCKS).toBe('0')
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})

describe.skipIf(process.platform === 'win32')('runGit', () => {
  it('kills a hung command and returns a readable timeout', async () => {
    const dir = tempDir()
    const script = join(dir, 'git')
    writeFileSync(script, '#!/bin/sh\nsleep 5\n')
    chmodSync(script, 0o755)
    const previousPath = process.env.PATH
    process.env.PATH = `${dir}:${previousPath ?? ''}`
    try {
      await expect(runGit(dir, ['status'], { timeoutMs: 50 })).rejects.toBeDefined()
      const result = await runGitResult(dir, ['status'], { timeoutMs: 50 })
      expect(result.ok).toBe(false)
      expect(result.stderr).toMatch(/timed out|sleep|SIGKILL|killed/i)
    } finally {
      process.env.PATH = previousPath
    }
  })
})
