import type { HeliosLanguage } from './language.js'

/** Roles the operator can take for one delivery run. */
export const userRoles = ['frontend', 'backend', 'fullstack'] as const
export type UserRole = typeof userRoles[number]

export type RoleStage = 'requirements' | 'design' | 'development' | 'review' | 'testing' | 'conflict' | 'general'

/**
 * Normalize the role supplied by the calling AI or a slash command.
 *
 * Besides the canonical ids this accepts common English spellings and the
 * Chinese role names so a direct command does not fail on formatting alone.
 * Unknown values return undefined and are rejected before a run is created.
 */
export function normalizeUserRole(value: unknown): UserRole | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim().toLowerCase().replace(/[\s_-]+/g, '')
  switch (key) {
    case 'frontend': case 'fe': case '前端': return 'frontend'
    case 'backend': case 'be': case '后端': return 'backend'
    case 'fullstack': case 'full': case '全栈': return 'fullstack'
    default: return undefined
  }
}

export function roleLabel(role: UserRole, language: HeliosLanguage = 'zh'): string {
  if (language === 'en') return { frontend: 'Frontend', backend: 'Backend', fullstack: 'Full-stack' }[role]
  return { frontend: '前端', backend: '后端', fullstack: '全栈' }[role]
}

const SCOPE: Record<UserRole, Record<HeliosLanguage, { heading: string; scope: string; focusLabel: string }>> = {
  frontend: {
    zh: { heading: '当前用户角色：前端。', scope: '角色范围：本次运行只按前端职责交付，重点完成页面、交互、客户端状态、接口消费与前端验证；后端业务实现、数据库结构与消息消费不属于本次分析或交付。需求或接口文档已经提供 Mock／示例时，它就是本次前端消费契约：只分析页面如何调用、展示和处理异常，不读取后端仓库或提供方实现，不要求后端冻结、实现或真实联调后才继续，也不因文档标有“占位／待确认”而额外澄清。只有 Mock 缺少完成前端行为所必需的信息时才提问。以上角色边界优先于通用步骤中的仓库、跨端、接口与联调要求。', focusLabel: '本阶段任务重点：' },
    en: { heading: 'Current user role: Frontend.', scope: 'Role scope: This run delivers only frontend work: pages, interactions, client state, API consumption and frontend verification. Backend business logic, database schemas and message consumers are outside both analysis and delivery. When the requirement or interface document provides a mock/example, treat it as the frontend consumption contract for this run: analyze only how the page calls, renders and handles errors. Do not inspect backend repositories or provider implementations, wait for backend finalization, implementation or live integration, or ask for clarification merely because the document says placeholder or to be confirmed. Ask only when the mock lacks information required for the frontend behavior. These role boundaries take precedence over generic repository, cross-platform, interface and integration instructions.', focusLabel: 'Focus for this stage: ' },
  },
  backend: {
    zh: { heading: '当前用户角色：后端。', scope: '角色范围：本次运行按后端职责交付，重点完成服务端业务逻辑、接口、数据模型与迁移、配置、权限、消息和外部集成；前端页面与客户端交互属于外部依赖，不作为本次代码交付，但必须写清接口契约、消费约束和联调验收条件。', focusLabel: '本阶段任务重点：' },
    en: { heading: 'Current user role: Backend.', scope: 'Role scope: This run delivers backend work covering server-side business logic, APIs, data models and migrations, configuration, permissions, messaging and external integrations. Frontend pages and client interactions are external dependencies rather than code to deliver in this run, but the API contract, consumption constraints and integration acceptance conditions must be stated explicitly.', focusLabel: 'Focus for this stage: ' },
  },
  fullstack: {
    zh: { heading: '当前用户角色：全栈。', scope: '角色范围：本次运行按全栈职责交付，端到端负责所需的前端、后端、接口、数据与配置改动，验证契约一致性和跨端联调；不得只改一层而把其余层留给未记录的假设。', focusLabel: '本阶段任务重点：' },
    en: { heading: 'Current user role: Full-stack.', scope: 'Role scope: This run delivers end to end across the required frontend, backend, API, data and configuration layers. Verify contract consistency and cross-layer integration; never implement one layer while leaving the others to unrecorded assumptions.', focusLabel: 'Focus for this stage: ' },
  },
}

const FOCUS: Record<UserRole, Record<RoleStage, { zh: string; en: string }>> = {
  frontend: {
    requirements: {
      zh: '需求阶段重点梳理页面入口、交互流程、展示与状态分支、请求与响应消费、空态、错误、权限、多语言、埋点和兼容性；已给 Mock 时直接转为前端调用与展示验收，不新增后端冻结、提供方仓库检查或真实联调等前置条件。',
      en: 'Requirements should cover page entry points, interaction flows, display and state branches, request/response consumption, empty states, errors, permissions, i18n, telemetry and compatibility. With a provided mock, define frontend consumption and rendering acceptance directly; do not add backend finalization, provider-repository inspection or live integration as prerequisites.',
    },
    design: {
      zh: '设计阶段聚焦组件、路由、状态管理、接口调用层、Mock 与降级、兼容性和前端影响面；已给 Mock 时只依据 Mock 设计消费边界，未给 Mock 时明确前端所需接口契约和必要澄清，不展开后端内部实现。',
      en: 'Design should focus on components, routing, state management, the API client layer, mocks and fallbacks, compatibility and the frontend impact map. With a provided mock, design the consumption boundary solely from it; without one, define the contract required by the frontend and clarify only what is necessary, without expanding backend internals.',
    },
    development: {
      zh: '开发阶段只实现前端代码和前端测试，不修改后端、DDL 或服务端配置；已给 Mock 时直接按 Mock 实现调用与降级，未给 Mock 且接口未就绪时记录前端所需契约和外部依赖，不把真实联调作为本次完成前提。',
      en: 'Development implements only frontend code and frontend tests; do not modify backend code, DDL or server configuration. With a provided mock, implement calls and fallbacks directly against it; without one and when the API is unavailable, record the contract required by the frontend and external dependencies. Live integration is not a completion prerequisite for this run.',
    },
    review: {
      zh: '评审阶段重点检查交互与状态流转、接口字段和错误示例的消费、空态与异常、权限、兼容性、可访问性和前端测试；已给 Mock 时以 Mock 为准，未给 Mock 时只核对前端消费契约，不评价后端实现或落地进度，也不要求真实联调证据。',
      en: 'Review should focus on interactions and state transitions, consumption of interface fields and error examples, empty and error states, permissions, compatibility, accessibility and frontend tests. Use the provided mock when available; otherwise check only the frontend consumption contract. Do not assess backend implementation or readiness, and do not require live integration evidence.',
    },
    testing: {
      zh: '测试阶段执行前端单元测试、组件测试和构建检查；已给 Mock 时按其覆盖页面正常与异常分支，未给 Mock 时使用与前端消费契约一致的测试替身。真实后端联调不属于本次前端验收，不得因未联调而阻塞或改用 deferred。',
      en: 'Testing should run frontend unit tests, component tests and build checks. Use the provided mock for normal and error branches when available; otherwise use test doubles consistent with the frontend consumption contract. Live backend integration is outside this frontend acceptance; do not block or mark criteria deferred merely because it was not run.',
    },
    conflict: {
      zh: '解决冲突时先保证前端交互、客户端状态和接口消费契约正确；不得借冲突修复扩展后端实现。',
      en: 'Resolve conflicts so frontend interactions, client state and API consumption remain correct; do not expand the backend implementation during a conflict fix.',
    },
    general: { zh: '围绕前端交付范围组织当前任务。', en: 'Organize the current task around the frontend delivery scope.' },
  },
  backend: {
    requirements: {
      zh: '需求阶段重点梳理业务规则、接口输入输出与错误码、权限、幂等、数据一致性与迁移兼容、运营配置；把前端需接入的字段、展示行为和联调验收写成可验证标准。',
      en: 'Requirements should cover business rules, API inputs, outputs and error codes, permissions, idempotency, data consistency, migration compatibility and operational configuration. Turn the fields, display behavior and integration checks the frontend must consume into verifiable acceptance criteria.',
    },
    design: {
      zh: '设计阶段聚焦接口契约、数据模型、事务与一致性、权限、迁移与回滚、配置开关和后端影响面；对前端只声明接口消费约束和需配合的改动。',
      en: 'Design should focus on API contracts, data models, transactions and consistency, permissions, migrations and rollback, configuration switches and the backend impact map. For the frontend, define only API consumption constraints and required coordinated changes.',
    },
    development: {
      zh: '开发阶段只实现后端业务、接口、数据与 DDL、配置、消息和后端测试，不修改前端页面与客户端代码；需要前端接入的内容写入交接说明和外部依赖。',
      en: 'Development implements only backend logic, APIs, data and DDL, configuration, messaging and backend tests; do not modify frontend pages or client code. Put required frontend work in the handoff notes and external dependencies.',
    },
    review: {
      zh: '评审阶段重点检查业务规则、接口契约、权限与安全、数据一致性与迁移回滚、兼容性、性能和错误处理；前端展示不属于本次实现范围。',
      en: 'Review should focus on business rules, API contracts, permissions and security, data consistency, migrations and rollback, compatibility, performance and error handling. Frontend presentation is outside this implementation scope.',
    },
    testing: {
      zh: '测试阶段优先执行后端单元测试、集成与接口测试、数据迁移验证；只能在客户端或真实环境完成的展示交互验收，在当前环境无法执行时标记 deferred 并写清人工步骤。',
      en: 'Testing should run backend unit, integration and API tests and migration checks. When display or interaction acceptance can only run in a client or real environment unavailable here, mark it deferred and document the manual steps.',
    },
    conflict: {
      zh: '解决冲突时先保证后端业务规则、数据一致性和接口契约正确；不得借冲突修复扩展前端页面实现。',
      en: 'Resolve conflicts so backend business rules, data consistency and API contracts remain correct; do not expand frontend page implementation during a conflict fix.',
    },
    general: { zh: '围绕后端交付范围组织当前任务。', en: 'Organize the current task around the backend delivery scope.' },
  },
  fullstack: {
    requirements: {
      zh: '需求阶段端到端梳理用户流程、前端交互、后端规则、接口契约、数据与配置改动以及跨端联调验收，避免只覆盖一层。',
      en: 'Requirements should trace the full user flow across frontend interactions, backend rules, API contracts, data and configuration changes and cross-layer integration acceptance; do not cover only one layer.',
    },
    design: {
      zh: '设计阶段给出端到端方案，覆盖接口与数据模型、前后端改动边界、迁移与回滚、兼容性和联调验证方式，并说明跨层契约如何保持一致。',
      en: 'Design should give an end-to-end plan covering APIs and data models, frontend and backend change boundaries, migrations and rollback, compatibility and integration verification, and explain how contracts stay consistent across layers.',
    },
    development: {
      zh: '开发阶段端到端实现所需的前端、后端、接口、数据与配置改动，补充各层测试并验证契约一致性；不得只改一层而把其余工作留给未记录的假设。',
      en: 'Development implements the required frontend, backend, API, data and configuration changes end to end, adds tests for each layer and verifies contract consistency; never implement one layer while leaving the rest to unrecorded assumptions.',
    },
    review: {
      zh: '评审阶段跨层核对契约一致性、数据流、交互行为、兼容性、安全、性能与测试覆盖，重点关注层间错配和回归。',
      en: 'Review should check contract consistency, data flow, interaction behavior, compatibility, security, performance and test coverage across layers, focusing on mismatches and regressions between them.',
    },
    testing: {
      zh: '测试阶段执行后端接口与数据验证、前端单元测试与构建检查，以及当前环境可行的端到端验证；只能在真实环境执行的部分标记 deferred 并写清人工验收步骤。',
      en: 'Testing should run backend API and data validation, frontend unit tests and build checks, and any end-to-end checks this environment supports. Mark checks that need a real environment deferred and document the manual acceptance steps.',
    },
    conflict: {
      zh: '解决冲突时同时核对前后端契约、数据流和各层改动意图，优先保留各层正确行为。',
      en: 'Resolve conflicts by checking the API contract, data flow and intent of changes on both sides, preserving correct behavior in each layer.',
    },
    general: { zh: '围绕端到端交付范围组织当前任务。', en: 'Organize the current task around the end-to-end delivery scope.' },
  },
}

/** Role-specific scope and stage focus injected into stage prompts unless run.policyProfile is minimal. */
export function roleGuidance(role: UserRole, stage: RoleStage, language: HeliosLanguage): string {
  const copy = SCOPE[role][language]
  const focus = FOCUS[role][stage][language]
  return [copy.heading, copy.scope, `${copy.focusLabel}${focus}`].join('\n')
}

/** Role context for conflict fixing; injected by integration.ts. */
export function roleConflictGuidance(role: UserRole, language: HeliosLanguage): string {
  return roleGuidance(role, 'conflict', language)
}
