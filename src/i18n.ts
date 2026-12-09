import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SCHEMA, Type, load } from 'js-yaml'
import type { HeliosLanguage, LanguageSetting } from './language.js'

export type { HeliosLanguage, LanguageSetting } from './language.js'

// Profile patches may contain `!!js` expressions; they are data here, so keep
// the scalar text instead of failing the whole parse.
const jsExpression = new Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  construct: (value: string) => value,
})

function findLocalePreference(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findLocalePreference(item)
      if (found) return found
    }
    return undefined
  }
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  if (record.id === 'locale') {
    const config = record.config
    if (config && typeof config === 'object') {
      const preference = (config as Record<string, unknown>).preference
      if (typeof preference === 'string') return preference
    }
  }
  for (const child of Object.values(record)) {
    const found = findLocalePreference(child)
    if (found) return found
  }
  return undefined
}

const preferenceCache = new Map<string, { mtimeMs: number; value: string | undefined }>()

function readPreference(path: string): string | undefined {
  try {
    const { mtimeMs } = statSync(path)
    const cached = preferenceCache.get(path)
    if (cached?.mtimeMs === mtimeMs) return cached.value
    const value = findLocalePreference(load(readFileSync(path, 'utf8'), { schema: DEFAULT_SCHEMA.extend([jsExpression]) }))
    preferenceCache.set(path, { mtimeMs, value })
    return value
  } catch {
    preferenceCache.delete(path)
    return undefined
  }
}

/**
 * Resolve the Host-side language.
 *
 * `auto` follows the durable DSH locale preference (`id: locale`, written by
 * the client language switch). Without a stored preference the plugin keeps
 * the historical Chinese default; unsupported stored locales fall back to
 * English, matching the Client dictionary fallback.
 */
export function detectLanguage(
  setting: LanguageSetting,
  profileDir = process.env.DSH_PROFILE_DIR,
  home = process.env.DSH_HOME,
): HeliosLanguage {
  if (setting !== 'auto') return setting
  const directory = profileDir ?? (process.env.DSH_PROFILE && home ? join(home, 'profiles', process.env.DSH_PROFILE) : undefined)
  const preference = (directory ? readPreference(join(directory, 'cordis.patch.yml')) : undefined)
    ?? (home ? readPreference(join(home, 'cordis.patch.yml')) : undefined)
  if (!preference) return 'zh'
  const normalized = preference.toLowerCase()
  if (normalized.startsWith('zh')) return 'zh'
  if (normalized.startsWith('en')) return 'en'
  return 'en'
}
