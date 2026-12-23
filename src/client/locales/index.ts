/** Helios client locale namespace: one merged dictionary owned by the UI modules. */
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { en as commonEn, zh as commonZh } from './common.js'
import { en as cardEn, zh as cardZh } from './card.js'
import { en as centerEn, zh as centerZh } from './center.js'
import { en as settingsEn, zh as settingsZh } from './settings.js'
import { en as comparisonEn, zh as comparisonZh } from './comparison.js'
import { en as activityEn, zh as activityZh } from './activity.js'
import { en as pilotEn, zh as pilotZh } from './pilot.js'
import { en as effortEn, zh as effortZh } from './effort.js'
import { en as qualityEn, zh as qualityZh } from './quality.js'
import { en as cohortEn, zh as cohortZh } from './cohort.js'
import { en as applyEn, zh as applyZh } from './apply.js'
import { en as decisionEn, zh as decisionZh } from './decision.js'
import { en as recoveryEn, zh as recoveryZh } from './recovery.js'

/** Locale namespace every Helios slot registers with. */
export const HELIOS_LOCALE = 'helios'

export const en = { ...commonEn, ...cardEn, ...centerEn, ...settingsEn, ...comparisonEn, ...activityEn, ...pilotEn, ...effortEn, ...qualityEn, ...cohortEn, ...applyEn, ...decisionEn, ...recoveryEn }

export type HeliosKey = keyof typeof en

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    helios: HeliosKey
  }
}

export const zh: Record<HeliosKey, string> = { ...commonZh, ...cardZh, ...centerZh, ...settingsZh, ...comparisonZh, ...activityZh, ...pilotZh, ...effortZh, ...qualityZh, ...cohortZh, ...applyZh, ...decisionZh, ...recoveryZh }

export const dictionaries = { en, zh }
