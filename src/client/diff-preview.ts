import type { ChangeFile } from '../domain.js'

export function diffSource(file: ChangeFile, canReadHistory: boolean) {
  const preview = file.diffPreview
  if (file.binary) return { reason: 'binary' } as const
  const partial = preview?.reason === 'limit' && preview.truncated && !!preview.text
  // The list preview can reject a large patch without storing bytes. The
  // sidebar can fetch that file on demand with a larger limit.
  if (preview?.reason === 'limit' && !partial && !preview.text && canReadHistory) return { historical: true } as const
  if (preview?.reason && !partial) return { reason: preview.reason } as const
  if (preview) return { text: preview.text, truncated: preview.truncated } as const
  return canReadHistory ? { historical: true } as const : { reason: 'unavailable' } as const
}

/** File headers start with ---/+++ too; only lines inside hunks are edits. */
export function diffLines(text: string) {
  let inHunk = false
  return text.split('\n').map(line => {
    if (line.startsWith('diff --git ')) inHunk = false
    if (line.startsWith('@@')) {
      inHunk = true
      return { line, kind: 'hunk' }
    }
    const kind = inHunk && line.startsWith('+') ? 'add' : inHunk && line.startsWith('-') ? 'del' : undefined
    return { line, kind }
  })
}
