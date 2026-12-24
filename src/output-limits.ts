/** Shared character limits for model-owned structured text.
 *
 * DSH's enforced JSON Schema subset does not support maxLength. The Zod
 * schemas remain authoritative; config descriptions and prompts use these
 * values to tell the model before it submits. References are locators, not
 * general-purpose log fields.
 */
export const OUTPUT_LIMITS = {
  summary: 4000,
  artifact: 200000,
  findingMessage: 2000,
  findingFile: 500,
  findingCode: 4000,
  checkName: 200,
  checkCommand: 2000,
  checkOutput: 12000,
  criterionId: 50,
  criterionText: 2000,
  evidenceDetail: 2000,
  evidenceReference: 2000,
  gapSource: 200,
  gapDetail: 1000,
  taskTitle: 300,
  taskDetail: 2000,
  repositoryPath: 1000,
  comparisonReference: 500,
  comparisonDetail: 1000,
  exclusionReason: 500,
} as const
