/** Helios client locale namespace: one merged dictionary owned by the UI modules. */
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { en as commonEn, zh as commonZh } from './common.js'
import { en as cardEn, zh as cardZh } from './card.js'
import { en as centerEn, zh as centerZh } from './center.js'
import { en as settingsEn, zh as settingsZh } from './settings.js'

/** Locale namespace every Helios slot registers with. */
export const HELIOS_LOCALE = 'helios'

export const en = { ...commonEn, ...cardEn, ...centerEn, ...settingsEn }

export type HeliosKey = keyof typeof en

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    helios: HeliosKey
  }
}

export const zh: Record<HeliosKey, string> = { ...commonZh, ...cardZh, ...centerZh, ...settingsZh }

export const dictionaries = { en, zh }
