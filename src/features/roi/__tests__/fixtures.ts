/**
 * ROI 前端测试的 DTO 夹具。
 *
 * 字段与 `shared/types.ts`（镜像 Rust `models/roi.rs`）一一对应；
 * 默认值代表「默认口径：主会话 + 近 30 天、覆盖完整」的健康快照。
 */

import type {
  CostBlock,
  Coverage,
  ErrorsBlock,
  LatencyBlock,
  ModelLatencyRow,
  ModelRow,
  OutcomesBlock,
  Percentiles,
  RoiSnapshot,
  SubagentsBlock,
  ToolsBlock,
  VariantRow,
} from '@shared/types'

export function coverage(measured = 0, total = 0): Coverage {
  return { measured, total }
}

export function percentiles(overrides: Partial<Percentiles> = {}): Percentiles {
  return { p50: 0, p90: 0, p95: 0, sample: 0, estimated: false, ...overrides }
}

export function makeOutcomes(overrides: Partial<OutcomesBlock> = {}): OutcomesBlock {
  return {
    recorded: coverage(68, 68),
    inferred: coverage(68, 68),
    recordedCounts: { succeeded: 66, failed: 1, interrupted: 1, unfinished: 0 },
    inferredCounts: { succeeded: 66, failed: 1, interrupted: 1, unfinished: 0 },
    ...overrides,
  }
}

export function makeErrors(overrides: Partial<ErrorsBlock> = {}): ErrorsBlock {
  return {
    total: 0,
    affectedSessions: 0,
    finishCoverage: coverage(0, 0),
    byType: [],
    byDay: [],
    retries: { autoRetries: 0, resumeSessions: 0, resumeAttempts: 0 },
    ...overrides,
  }
}

export function makeLatency(overrides: Partial<LatencyBlock> = {}): LatencyBlock {
  return {
    ttft: percentiles({ p50: 2100, p90: 4200, p95: 5900, sample: 7204 }),
    total: percentiles({ p50: 38000, p90: 96000, p95: 120000, sample: 7204 }),
    outputSpeed: percentiles({ p50: 42, p90: 80, p95: 100, sample: 7000 }),
    ttftCoverage: coverage(7204, 8574),
    dataSinceMs: Date.UTC(2026, 10, 17, 4),
    byModel: [],
    fallbackSessions: 0,
    ...overrides,
  }
}

export function makeModelLatency(overrides: Partial<ModelLatencyRow> = {}): ModelLatencyRow {
  return {
    model: 'claude-sonnet-4.5',
    provider: 'anthropic',
    variant: 'high',
    ttft: percentiles({ p50: 2000, p90: 4000, p95: 5000, sample: 100 }),
    sample: 100,
    sampleInsufficient: false,
    ...overrides,
  }
}

export function makeModelRow(overrides: Partial<ModelRow> = {}): ModelRow {
  return {
    model: 'claude-sonnet-4.5',
    provider: 'anthropic',
    sessions: 40,
    messages: 800,
    cost: 12.5,
    ttftP50: 2100,
    sampleInsufficient: false,
    ...overrides,
  }
}

export function makeVariantRow(overrides: Partial<VariantRow> = {}): VariantRow {
  return {
    model: 'claude-sonnet-4.5',
    provider: 'anthropic',
    variant: 'high',
    sessions: 30,
    messages: 1656,
    outcomes: coverage(30, 30),
    successRate: 0.98,
    ttftP50: 2000,
    avgOutput: 780,
    cost: 5.53,
    sampleInsufficient: false,
    ...overrides,
  }
}

export function makeCost(overrides: Partial<CostBlock> = {}): CostBlock {
  return {
    total: 0,
    byOutcome: [],
    failedWaste: 0,
    interruptedCost: 0,
    errorMessageCost: 0,
    freeMessages: 0,
    unusedMessages: 0,
    subagent: { amount: 0, shareOfAll: 0, inScope: false },
    reconciliation: {
      sessionSum: 0,
      messageSum: 0,
      delta: 0,
      sessionsChecked: 0,
      mismatchedSessions: 0,
      maxSessionDelta: 0,
    },
    ...overrides,
  }
}

export function makeTools(overrides: Partial<ToolsBlock> = {}): ToolsBlock {
  return {
    calls: 0,
    completed: 0,
    errors: 0,
    running: 0,
    errorRate: 0,
    sources: { newTable: 0, inline: 0 },
    byTool: [],
    byModel: [],
    byDay: [],
    ...overrides,
  }
}

export function makeSubagents(overrides: Partial<SubagentsBlock> = {}): SubagentsBlock {
  return {
    sessions: 0,
    cost: 0,
    costShare: 0,
    maxDepth: 0,
    topParents: [],
    ...overrides,
  }
}

export function makeSnapshot(overrides: Partial<RoiSnapshot> = {}): RoiSnapshot {
  return {
    generatedAtMs: Date.UTC(2026, 11, 9, 8, 40, 12),
    elapsedMs: 412,
    measurement: 'ready',
    window: { range: '30d', startMs: null, endMs: null },
    scope: {
      mode: 'root',
      rootSessions: 68,
      subagentSessions: 1536,
      countedSessions: 68,
      messages: 8574,
    },
    outcomes: makeOutcomes(),
    errors: makeErrors(),
    latency: makeLatency(),
    cost: makeCost(),
    variants: [],
    models: [],
    tools: makeTools(),
    subagents: makeSubagents(),
    unavailable: [],
    ...overrides,
  }
}
