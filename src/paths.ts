import { isAbsolute } from 'node:path'

/** Reject absolute paths, parent escapes and NUL bytes before joining onto a worktree. */
export function safeRelativePath(path: string): boolean {
  return path.length > 0 && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !path.includes('\0')
}
