import { describe, expect, it } from 'vitest'
import { childMeter } from '../src/child-usage.js'
import { emptyUsage, type UsageRoutes } from '../src/usage.js'
import { renderUsage } from '../src/usage-format.js'

const source = { provider: 'p', model: 'm' }
const price = { ...source, input: 2, output: 5, cacheRead: 0.5, cacheWrite: 3 }
const sample = { inputTokens: 10, outputTokens: 20, reasoningTokens: 8, cacheReadTokens: 8, cacheWriteTokens: 2 }
const event = (seq: number, type: string, data = {}) => ({ seq, type, data: { turn: 1, step: 1, ...data } })
const message = (seq: number, usage: unknown, route = source) => event(seq, 'assistant/message', { usage, message: { source: route } })
const chunk = (usage: unknown) => ({ type: 'chunk', chunk: { type: 'usage', usage } })

describe('stage subagent metering', () => {
  it('counts retries and failed attempts, not overlapping chunks, reasoning twice, or duplicate live events', () => {
    const u = emptyUsage()
    const meter = childMeter(u, [price])
    meter(event(0, 'step/start'))
    meter(event(1, 'assistant/attempt', { stream: [chunk({ ...sample, inputTokens: 1 }), chunk(sample)] }))
    meter(event(2, 'llm/retry'))
    meter(event(3, 'llm/retry-started'))
    const success = event(4, 'assistant/message', { message: { source }, usage: sample, stream: [chunk({ ...sample, outputTokens: 50 })] })
    meter(success)
    meter(success)
    meter(event(5, 'step/end'))
    expect(u).toEqual({ ...emptyUsage(), activations: 1, attempts: 2, measured: 2, priced: 1, totalTokens: 80,
      inputTokens: 20, outputTokens: 40, cacheReadTokens: 16, cacheWriteTokens: 4, estimatedUsd: 0.00013 })
    expect(renderUsage(u, 'zh')).toContain('估算费用 USD 0.00013（1/2）')
  })

  it('distinguishes missing activations, aborted starts, and measured zero', () => {
    const u = emptyUsage()
    childMeter(u, [price])
    const meter = childMeter(u, [price])
    meter(event(0, 'step/start'))
    meter(event(1, 'step/end'))
    expect(u).toMatchObject({ activations: 2, unobserved: 1, attempts: 1, measured: 0, priced: 0 })
    expect(renderUsage(u, 'en')).toContain('tokens —')
    meter(event(2, 'assistant/message', { message: { source }, stream: [chunk({ totalTokens: 0, inputTokens: 0, outputTokens: 0 })] }))
    expect(renderUsage(u, 'en')).toContain('tokens 0 (1/2 attempts measured) · estimated cost USD 0')
  })

  it('never infers a cache price or a route when some information is missing', () => {
    const u = emptyUsage()
    const meter = childMeter(u, [{ ...source, input: 2, output: 5 }])
    meter(message(1, { inputTokens: 8, outputTokens: 2, totalTokens: 17 }))
    meter(message(2, sample))
    meter(message(3, { inputTokens: 8, outputTokens: 2, totalTokens: 10 }, { ...source, provider: 'unknown' }))
    expect(u).toMatchObject({ attempts: 3, measured: 3, totalTokens: 67, unclassifiedTokens: 7, priced: 0, estimatedUsd: 0 })
    expect(renderUsage(u, 'zh')).toContain('估算费用 —')
    meter(message(4, { inputTokens: 8, outputTokens: 2, totalTokens: 10 }))
    expect(u.priced).toBe(1)
  })

  it('records only the matched rate and priced quantities for each route without logging replay state', () => {
    const u = emptyUsage()
    const routes: UsageRoutes = []
    const meter = childMeter(u, [price, { ...price, model: 'unused' }], routes)
    const sourceWithState = { ...source, replayState: 'private' }
    meter(message(1, sample, sourceWithState))
    meter(message(2, { inputTokens: 1, outputTokens: 1, totalTokens: 3 }))
    meter(message(3, sample))
    expect(routes).toEqual([{ ...source, measured: 3, priced: 2, pricedInput: 20, pricedOutput: 40, pricedCacheRead: 16,
      pricedCacheWrite: 4, ratesUsdPerMillion: { input: 2, output: 5, cacheRead: 0.5, cacheWrite: 3 } }])
    for (let i = 4; i < 24; i++) meter(message(i, sample, { ...source, model: `extra-${i}` }))
    expect(routes).toHaveLength(16)
    expect(u.measured).toBe(23)
  })

  it('rejects inconsistent, partial or unsafe counts instead of guessing from text', () => {
    const u = emptyUsage()
    const meter = childMeter(u, [price])
    const invalid = [undefined, { inputTokens: 5, outputTokens: 2 }, { ...sample, totalTokens: 39 },
      { ...sample, totalTokens: 41 }, { ...sample, reasoningTokens: 21 }, { ...sample, outputTokens: 0.2 },
      { ...sample, cacheReadTokens: -1 }, { ...sample, cacheWriteTokens: NaN }, { ...sample, inputTokens: Number.MAX_SAFE_INTEGER }]
    invalid.forEach((value, i) => meter(message(i, value)))
    expect(u).toEqual({ ...emptyUsage(), activations: 1, attempts: invalid.length })
  })
})
