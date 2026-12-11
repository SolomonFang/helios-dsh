/** Stage identity by workflow id or agent preset; custom workflows rename stages but keep presets. */
export function isRequirementsStage(stageId: string, preset?: string): boolean {
  return stageId === 'requirements' || preset === 'helios-requirements'
}

export function isDesignStage(stageId: string, preset?: string): boolean {
  return stageId === 'design' || preset === 'helios-design'
}

export function isDevelopmentStage(stageId: string, preset?: string): boolean {
  return stageId === 'development' || preset === 'helios-development'
}

export function isReviewStage(stageId: string, preset?: string): boolean {
  return stageId === 'review' || preset === 'helios-review'
}

export function isTestingStage(stageId: string, preset?: string): boolean {
  return stageId === 'testing' || preset === 'helios-testing'
}

/** Stages that verify a delivery and must revalidate when the code version moves. */
export function isDeliveryCheckStage(stageId: string, preset?: string): boolean {
  return isReviewStage(stageId, preset) || isTestingStage(stageId, preset)
}
