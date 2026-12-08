import { afterEach, describe, expect, it } from 'vitest'
import {
  actionLabel, formatDateTime, formatDuration, getActiveLocale, modeLabel, setActiveLocale, stageLabel, statusLabel,
  type HeliosTranslate,
} from '../src/client/copy.js'

const raw = ((key: string) => key) as HeliosTranslate
const withParams = ((key: string, params?: Record<string, unknown>) => params ? `${key}(${JSON.stringify(params)})` : key) as HeliosTranslate

afterEach(() => setActiveLocale('en'))

describe('shared labels', () => {
  it('maps every status through the common namespace', () => {
    for (const status of ['queued', 'running', 'waiting_approval', 'paused', 'completed', 'cancelled', 'failed', 'pending', 'pausedError', 'needsClarification'] as const) {
      expect(statusLabel(raw, status)).toMatch(/^status\./)
    }
  })

  it('translates built-in stages and keeps custom ids verbatim', () => {
    expect(stageLabel(raw, 'design')).toBe('stage.design')
    expect(stageLabel(raw, 'security-review')).toBe('security-review')
  })

  it('maps modes and actions, including resume', () => {
    expect(modeLabel(raw, 'fast')).toBe('mode.fast')
    expect(actionLabel(raw, 'resume')).toBe('action.resume')
    expect(actionLabel(raw, 'reviewApproval')).toBe('action.reviewApproval')
    expect(actionLabel(raw, 'pause')).toBe('action.pause')
    expect(actionLabel(raw, 'unknown-action')).toBe('unknown-action')
  })
})

describe('time formatting', () => {
  it('uses the active locale instead of a hardcoded one', () => {
    setActiveLocale('en-US')
    const english = formatDateTime(raw, '2026-12-01T10:30:00.000Z')
    setActiveLocale('zh-CN')
    const chinese = formatDateTime(raw, '2026-12-01T10:30:00.000Z')
    expect(english).not.toBe(chinese)
    expect(english).toContain('2026')
    expect(chinese).toContain('2026')
  })

  it('falls back to an unknown marker for missing or invalid timestamps', () => {
    expect(formatDateTime(raw, undefined)).toBe('time.unknown')
    expect(formatDateTime(raw, 'not-a-date')).toBe('time.unknown')
  })

  it('formats durations with placeholders', () => {
    expect(formatDuration(withParams, 42)).toContain('"seconds":42')
    expect(formatDuration(withParams, 125)).toContain('"minutes":2')
    expect(formatDuration(withParams, 7325)).toContain('"hours":2')
    expect(formatDuration(withParams, Number.NaN)).toBe('time.unknown')
  })

  it('tracks the locale set by the client entry', () => {
    setActiveLocale('zh-CN')
    expect(getActiveLocale()).toBe('zh-CN')
  })
})
