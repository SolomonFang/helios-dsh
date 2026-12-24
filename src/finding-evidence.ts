import { OUTPUT_LIMITS } from './output-limits.js'

export function findingFile(file: string | undefined, fallback: string): string {
  return file && file.length <= OUTPUT_LIMITS.findingFile ? file : fallback
}

/** Keep model/Host evidence within the persisted StageFinding contract. */
export function findingSource(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value)
  const marker = '\n… [excerpt truncated]'
  return text.length <= OUTPUT_LIMITS.findingCode ? text : text.slice(0, OUTPUT_LIMITS.findingCode - marker.length) + marker
}
