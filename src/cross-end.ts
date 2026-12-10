import type { RunSnapshot } from './domain.js'

/** Platform mentions that make a requirement cross-platform. */
const PLATFORMS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'app', pattern: /(?:^|[^A-Za-z])(?:APP|App|app)(?![A-Za-z])|移动端|手机端|iOS|Android/u },
  { label: 'pc', pattern: /中控|PC\s?端|\bPC\b|Web\s?主站|网页端/u },
  { label: 'mini-program', pattern: /小程序/u },
  { label: 'h5', pattern: /\bH5\b/u },
]

/** Phrases that state a divergence between platforms rather than a single one. */
const DIVERGENCE = /端间|跨端|不一致|不同步|比\s*(?:APP|移动端|中控|PC)\s*(?:少|多)|(?:APP|移动端|中控)\s*(?:正常|不正常)/u

const API_PATH = /\/[A-Za-z0-9._-]+\/api\/[A-Za-z0-9/_.{}:{}-]+/gu
const FILE_PATH = /(?:[\w.-]+\/)+[\w.-]+\.(?:js|jsx|ts|tsx|vue|java|kt|go|py)(?::\d+)?/gu

export interface CrossEndSignal {
  labels: string[]
  /** Strings worth grepping in a counterpart repository. */
  anchors: string[]
  /** True when the requirement spans platforms or states a platform divergence. */
  required: boolean
}

function collect(text: string, pattern: RegExp, limit: number): string[] {
  const found: string[] = []
  for (const match of text.matchAll(pattern)) {
    const value = match[0].replace(/[.,;，。；]+$/u, '')
    if (!found.includes(value)) found.push(value)
    if (found.length >= limit) break
  }
  return found
}

/**
 * Recognise a cross-platform requirement and extract anchors useful for
 * comparing implementations.
 *
 * Read-only stages look at one repository at a time. When the requirement says
 * one platform behaves differently, the counterpart implementation is the
 * cheapest evidence, so the caller can require either that comparison or an
 * explicit exclusion reason.
 */
export function crossEndSignal(...inputs: Array<string | undefined>): CrossEndSignal {
  const text = inputs.filter(Boolean).join('\n')
  if (!text.trim()) return { labels: [], anchors: [], required: false }
  const labels = PLATFORMS.filter(platform => platform.pattern.test(text)).map(platform => platform.label)
  const anchors = [...new Set([...collect(text, API_PATH, 6), ...collect(text, FILE_PATH, 4)])]
  return { labels, anchors, required: labels.length >= 2 || DIVERGENCE.test(text) }
}

/** Signal for one run: its task, the host-fetched facts and the spec headings. */
export function runCrossEndSignal(run: RunSnapshot): CrossEndSignal {
  return crossEndSignal(
    run.task,
    run.externalContext?.text,
    run.spec?.sections.join('\n'),
    run.spec?.metadata ? Object.values(run.spec.metadata).join('\n') : undefined,
  )
}

/**
 * Guess a repository's platform from its directory name.
 *
 * The candidate list is a list of paths, so "which one is the APP" is otherwise
 * unanswerable. This is a hint only and is rendered as such.
 */
export function guessPlatform(name: string): string | undefined {
  if (/app|mobile|client|ios|android/iu.test(name)) return 'app'
  if (/web|pc|portal|h5/iu.test(name)) return 'pc/web'
  if (/bff|gateway|proxy/iu.test(name)) return 'bff'
  if (/service|server|api|backend|core/iu.test(name)) return 'service'
  return undefined
}
