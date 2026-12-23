import { z } from 'zod'

const count = z.number().int().nonnegative().safe()
// Zero sums only describe the measured subset. Coverage travels with every
// subtotal: no usage record is not an observed zero-token request.
export const usageSchema = z.object({
  activations: count, unobserved: count, attempts: count, measured: count, missingExecutions: count,
  totalTokens: count, inputTokens: count, outputTokens: count,
  cacheReadTokens: count, cacheWriteTokens: count, unclassifiedTokens: count,
  priced: count, estimatedUsd: z.number().nonnegative(),
})
export type Usage = z.infer<typeof usageSchema>

export function emptyUsage(): Usage {
  return {
    activations: 0, unobserved: 0, attempts: 0, measured: 0, missingExecutions: 0,
    totalTokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    unclassifiedTokens: 0, priced: 0, estimatedUsd: 0,
  }
}

const fields = Object.keys(emptyUsage()) as (keyof Usage)[]
export function addUsage(target: Usage, source: Usage) {
  for (const field of fields) target[field] += source[field]
}

// A single currency and denominator across the journal; no implicit fallback
// from a cache price to the regular input price, or from one route to another.
const rate = z.number().min(0).max(1_000_000)
const rates = z.object({
  input: rate, output: rate, cacheRead: rate.optional(), cacheWrite: rate.optional(),
}).strict()
const route = { provider: z.string().trim().min(1).max(256), model: z.string().trim().min(1).max(256) }
export const tokenPricesSchema = z.array(rates.extend(route)).max(128).refine(rows => new Set(rows.map(r => JSON.stringify([r.provider, r.model]))).size === rows.length,
  'Duplicate provider/model in tokenPricesUsdPerMillion')
export type TokenPrices = z.infer<typeof tokenPricesSchema>

// Per-execution audit trail, never included in cohort reports. Keep only the
// matched rate and its priced quantities, not the operator's whole rate table.
export const maxUsageRoutes = 16
export const usageRoutesSchema = z.array(z.object({
  ...route, measured: count, priced: count, ratesUsdPerMillion: rates.optional(),
  pricedInput: count, pricedOutput: count, pricedCacheRead: count, pricedCacheWrite: count,
})).max(maxUsageRoutes)
export type UsageRoutes = z.infer<typeof usageRoutesSchema>
