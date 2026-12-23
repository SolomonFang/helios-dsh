import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { maxUsageRoutes, type TokenPrices, type Usage, type UsageRoutes } from './usage.js'

type Route = { provider?: string; model?: string }
type Sample = NonNullable<SessionEvent<'assistant/message'>['data']['usage']>
type RecordData = {
  turn?: number; step?: number; usage?: Sample; message?: { source?: Route }
  stream?: { type: string; chunk?: { type: string; usage?: Sample } }[]
}

function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}

function streamSample(stream: RecordData['stream']) {
  if (!Array.isArray(stream)) return
  return stream.findLast(item => item?.type === 'chunk' && item.chunk?.type === 'usage')?.chunk?.usage
}

function recordRoute(routes: UsageRoutes, { provider, model }: Route) {
  if (typeof provider !== 'string' || !provider.trim() || provider.length > 256 || provider.trim() !== provider
    || typeof model !== 'string' || !model.trim() || model.length > 256 || model.trim() !== model) return
  let receipt = routes.find(r => r.provider === provider && r.model === model)
  if (!receipt && routes.length < maxUsageRoutes) {
    receipt = { provider, model, measured: 0, priced: 0, pricedInput: 0, pricedOutput: 0, pricedCacheRead: 0, pricedCacheWrite: 0 }
    routes.push(receipt)
  }
  if (receipt) receipt.measured++
  return receipt
}

function measure(sum: Usage, sample: Sample, route: Route | undefined, prices: TokenPrices, routes: UsageRoutes) {
  const { inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write,
    reasoningTokens: reasoning, totalTokens } = sample
  if (!count(input) || !count(output) || (read !== undefined && !count(read)) || (write !== undefined && !count(write))) return
  // Reasoning tokens are a subset of output, never an additional charge.
  if (reasoning !== undefined && (!count(reasoning) || reasoning > output)) return
  const known = input + output + (read ?? 0) + (write ?? 0)
  const split = read !== undefined && write !== undefined
  const total = totalTokens === undefined && split ? known : totalTokens
  if (!count(total) || total < known || (split && total !== known) || !count(sum.totalTokens + total)) return
  sum.measured++
  sum.inputTokens += input
  sum.outputTokens += output
  sum.cacheReadTokens += read ?? 0
  sum.cacheWriteTokens += write ?? 0
  sum.unclassifiedTokens += total - known
  sum.totalTokens += total

  if (!route) return
  const receipt = recordRoute(routes, route)
  if (total !== known) return
  const price = prices.find(p => p.provider === route.provider && p.model === route.model)
  if (!price || (read && price.cacheRead === undefined) || (write && price.cacheWrite === undefined)) return
  if (receipt) {
    const { provider, model, ...rates } = price
    receipt.ratesUsdPerMillion ??= rates
    receipt.priced++
    receipt.pricedInput += input
    receipt.pricedOutput += output
    receipt.pricedCacheRead += read ?? 0
    receipt.pricedCacheWrite += write ?? 0
  }
  sum.priced++
  sum.estimatedUsd += (input * price.input + output * price.output
    + (read ?? 0) * (price.cacheRead ?? 0) + (write ?? 0) * (price.cacheWrite ?? 0)) / 1_000_000
}

/** One meter per fresh activation. Only committed, child-owned events in seq
 * order reach it. A step and every provider retry start a distinct attempt;
 * the closing message OR failed stream contributes at most one usage sample.
 * No event, text, stream, model name or configuration is retained in totals. */
export function childMeter(sum: Usage, prices: TokenPrices, routes: UsageRoutes = []) {
  sum.activations++
  sum.unobserved++
  let seen = false
  let last = -1
  let open: string | undefined
  const begin = (key: string) => {
    if (!seen) sum.unobserved--
    seen = true
    sum.attempts++
    open = key
  }
  return (event: unknown) => {
    const row = event as { type?: string; data?: RecordData; seq?: number } | null
    if (!row?.data || !count(row.seq) || row.seq <= last) return
    last = row.seq
    const { type, data } = row
    if (!count(data.turn) || !count(data.step)) return
    const key = `${data.turn}:${data.step}`
    if (type === 'step/start' || type === 'llm/retry-started') return begin(key)
    if (type === 'step/end' || type === 'llm/retry') {
      if (open === key) open = undefined
      return
    }
    if (type !== 'assistant/message' && type !== 'assistant/attempt') return
    // The child can already have started when the live listener attaches.
    if (open !== key) begin(key)
    open = undefined
    const message = type === 'assistant/message'
    const sample = (message ? data.usage : undefined) ?? streamSample(data.stream)
    if (sample) measure(sum, sample, message ? data.message?.source : undefined, prices, routes)
  }
}
