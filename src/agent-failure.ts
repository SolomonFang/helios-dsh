export interface AgentFailureEvidence {
  failureDetail(): string | undefined
}

export interface AgentStopResult {
  readonly stopReason: string
  readonly diagnostic?: string
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  try {
    return String(error)
  } catch {
    return '<unrenderable error>'
  }
}

export function agentStopDetail(result: AgentStopResult, evidence: AgentFailureEvidence): string {
  const diagnostic = result.diagnostic?.trim()
  if (diagnostic) return diagnostic
  if (result.stopReason === 'max-tokens') {
    return 'the model reached its output-token limit before returning a final result; increase the agent maxTokens or split the task'
  }
  if (result.stopReason === 'refusal') {
    return 'the agent declined the task or a policy blocked it before completion'
  }
  if (result.stopReason === 'aborted') {
    return 'the agent was interrupted before returning a final result (pause, cancellation, timeout, or disposal)'
  }
  const failure = evidence.failureDetail()
  if (failure) return failure
  if (result.stopReason === 'completed') {
    return 'the turn completed without a final structured JSON reply; the model should end with only the JSON object requested in the prompt'
  }
  if (result.stopReason === 'error') {
    return 'the model request or transport failed, but DSH emitted no provider diagnostic; retry the agent and inspect the child session if it recurs'
  }
  return `the backend returned stop reason "${result.stopReason}" without a final result or a diagnostic`
}
