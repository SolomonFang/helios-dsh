import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { RunSnapshot } from '../src/domain.js'
import { diffAddress, parseDiffAddress, registerSidebarDiff } from '../src/client/sidebar-diff.js'

const source = '/repo/a #1'
const file = { path: 'src/文件%.ts', changeType: 'added', diffPreview: { text: '+one' } } as const
const run = { id: 'run', sessionId: 'session', repositoryTargets: [{ sourcePath: source, deliveryHead: '123abc' }] } as RunSnapshot

describe('Helios sidebar resources', () => {
  it('round trips session, run, repository, revision and file identities', () => {
    const address = diffAddress(run, source, file.path)
    expect(parseDiffAddress(address)).toEqual({ session: 'session', run: 'run', source, revision: '123abc', path: file.path })
    expect(parseDiffAddress('dsh-resource://workspace/changes')).toBeUndefined()
    expect(parseDiffAddress('dsh-resource://helios-diff/%')).toBeUndefined()
  })
  it('selects the native tab with snapshot content and releases both registrations on disposal', () => {
    const removeBody = vi.fn(), removeType = vi.fn(), openResource = vi.fn()
    let dispose: () => void = () => {}
    const scope = { sidebarRightTabs: { register: vi.fn(() => removeType) }, sidebarRight: { openResource }, slots: { register: vi.fn(() => removeBody), inject: (_name: string, callback: () => () => void) => { dispose = callback() } } }
    const ctx = { inject: (_deps: string[], callback: (value: typeof scope) => void) => callback(scope) }
    const open = registerSidebarDiff(ctx as unknown as Context, vi.fn(), vi.fn())
    expect(open(run, source, file)).toBe(true)
    expect(openResource).toHaveBeenCalledWith(diffAddress(run, source, file.path), { kind: 'helios-diff', destination: 'sidebar', params: { file } })
    openResource.mockImplementationOnce(() => { throw Error('no mounted sidebar') })
    expect(open(run, source, file)).toBe(false)
    dispose()
    expect(open(run, source, file)).toBe(false)
    expect(removeType).toHaveBeenCalledOnce()
    expect(removeBody).toHaveBeenCalledOnce()
  })
})
