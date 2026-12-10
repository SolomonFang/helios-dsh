import { describe, expect, it } from 'vitest'
import { diffLines, diffSource } from '../src/client/diff-preview.js'

const file = { path: 'readme.md', changeType: 'modified' } as const

describe('delivery diff previews', () => {
  it('reads history only for legacy text files', () => {
    expect(diffSource(file, true)).toEqual({ historical: true })
    expect(diffSource(file, false)).toEqual({ reason: 'unavailable' })
    expect(diffSource({ ...file, binary: true }, true)).toEqual({ reason: 'binary' })
    expect(diffSource({ ...file, diffPreview: {} }, true).historical).toBeUndefined()
  })
  it.each(['sensitive', 'binary', 'limit', 'unavailable'] as const)('honors the recorded %s reason', reason => {
    expect(diffSource({ ...file, diffPreview: { reason, text: 'discard' } }, true)).toEqual({ reason })
  })
  it('loads history when the list stored no bytes because of the limit', () => {
    expect(diffSource({ ...file, diffPreview: { reason: 'limit' } }, true)).toEqual({ historical: true })
    expect(diffSource({ ...file, diffPreview: { reason: 'limit' } }, false)).toEqual({ reason: 'limit' })
  })

  it('preserves stored empty and truncated previews', () => {
    expect(diffSource({ ...file, diffPreview: { text: '', truncated: true } }, true)).toEqual({ text: '', truncated: true })
    expect(diffSource({ ...file, diffPreview: { reason: 'limit', text: 'partial', truncated: true } }, true)).toEqual({ text: 'partial', truncated: true })
  })
  it('distinguishes headers, context and edit lines, including edits starting with +/-', () => {
    const diff = '--- a/file\n+++ b/file\n@@ -1,2 +1,2 @@\n--- removed\n+++ added\n context'
    expect(diffLines(diff).map(row => row.kind)).toEqual([undefined, undefined, 'hunk', 'del', 'add', undefined])
  })
})
