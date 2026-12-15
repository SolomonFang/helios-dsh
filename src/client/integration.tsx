/**
 * The changed-file integration surface lives in `changes/` so the section,
 * repository groups, file rows and integration notices can evolve separately.
 * This module stays as the stable import point for the run card and tests.
 */
export { DeliveryIntegration, type DeliveryIntegrationProps } from './changes/index.js'
