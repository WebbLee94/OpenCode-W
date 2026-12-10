/**
 * ROI E2E 夹具：与 `src-tauri/src/models/roi.rs` 的 DTO 逐字段对应。
 *
 * 只用固定数值，便于断言；范围切换时由测试替换整份快照。
 */

export type RoiSnapshotFixture = ReturnType<typeof roiSnapshot>

const BASE = {
  generatedAtMs: 1_796_800_000_000,
  elapsedMs: 291,
  measurement: 'ready' as const,
  window: { range: '30d', startMs: 1_794_000_000_000, endMs: 1_796_800_000_000 },
  unavailable: [] as Array<{ metric: string; reason: string }>,
}

export function roiSnapshot(overrides: Record<string, unknown> = {}) {
  const base = {
    ...BASE,
    scope: {
      mode: 'root',
      rootSessions: 367,
      subagentSessions: 6352,
      countedSessions: 68,
      messages: 8574,
    },
    outcomes: {
      recorded: { measured: 68, total: 68 },
      inferred: { measured: 68, total: 68 },
      recordedCounts: { succeeded: 66, failed: 1, interrupted: 1, unfinished: 0 },
      inferredCounts: { succeeded: 66, failed: 1, interrupted: 1, unfinished: 0 },
    },
    errors: {
      total: 147,
      affectedSessions: 19,
      finishCoverage: { measured: 8574, total: 8574 },
      byType: [
        { kind: 'server', count: 111, sessions: 13, lastSeenMs: 1_796_700_000_000 },
        { kind: 'aborted', count: 31, sessions: 4, lastSeenMs: 1_796_600_000_000 },
        { kind: 'quota', count: 3, sessions: 1, lastSeenMs: 1_796_500_000_000 },
      ],
      byDay: [
        { date: '11-26', count: 3 },
        { date: '11-27', count: 0 },
        { date: '11-28', count: 5 },
        { date: '11-29', count: 2 },
        { date: '11-30', count: 8 },
        { date: '12-01', count: 4 },
        { date: '12-02', count: 1 },
        { date: '12-03', count: 6 },
        { date: '12-04', count: 0 },
        { date: '12-05', count: 3 },
        { date: '12-06', count: 9 },
        { date: '12-07', count: 2 },
        { date: '12-08', count: 12 },
        { date: '12-09', count: 7 },
      ],
      retries: { autoRetries: 132, resumeSessions: 8, resumeAttempts: 13 },
    },
    latency: {
      ttft: { p50: 2100, p90: 4200, p95: 5900, sample: 7204, estimated: false },
      total: { p50: 38000, p90: 96000, p95: 140000, sample: 7204, estimated: false },
      outputSpeed: { p50: 42, p90: 70, p95: 90, sample: 7204, estimated: false },
      ttftCoverage: { measured: 7204, total: 8574 },
      dataSinceMs: 1_795_000_000_000,
      fallbackSessions: 12,
      byModel: [
        {
          model: 'deepseek-v4.1-flash',
          provider: 'opencode-go',
          variant: 'high',
          ttft: { p50: 1800, p90: 3600, p95: 5200, sample: 4200, estimated: false },
          sample: 4200,
          sampleInsufficient: false,
        },
        {
          model: 'rare-model',
          provider: 'p',
          variant: 'low',
          ttft: { p50: 2500, p90: 0, p95: 0, sample: 12, estimated: false },
          sample: 12,
          sampleInsufficient: true,
        },
      ],
    },
    cost: {
      total: 28.64,
      byOutcome: [
        { outcome: 'succeeded', amount: 24.9, share: 0.87 },
        { outcome: 'failed', amount: 1.42, share: 0.05 },
        { outcome: 'interrupted', amount: 0.5, share: 0.02 },
        { outcome: 'unfinished', amount: 1.82, share: 0.06 },
      ],
      failedWaste: 1.42,
      interruptedCost: 0.5,
      errorMessageCost: 1.99,
      freeMessages: 214,
      unusedMessages: 96,
      subagent: { amount: 7.96, shareOfAll: 0.22, inScope: false },
      reconciliation: {
        sessionSum: 0,
        messageSum: 0,
        delta: 0,
        sessionsChecked: 0,
        mismatchedSessions: 0,
        maxSessionDelta: 0,
      },
    },
    variants: [
      {
        model: 'deepseek-v4.1-flash',
        provider: 'opencode-go',
        variant: 'high',
        sessions: 12,
        messages: 300,
        outcomes: { measured: 300, total: 300 },
        successRate: 0.98,
        ttftP50: 1800,
        avgOutput: 520,
        cost: 8.5,
        sampleInsufficient: false,
      },
      {
        model: 'deepseek-v4.1-flash',
        provider: 'opencode-go',
        variant: 'low',
        sessions: 2,
        messages: 12,
        outcomes: { measured: 12, total: 12 },
        successRate: 0.9,
        ttftP50: 2200,
        avgOutput: 400,
        cost: 0.6,
        sampleInsufficient: true,
      },
    ],
    models: [
      {
        model: 'deepseek-v4.1-flash',
        provider: 'opencode-go',
        sessions: 20,
        messages: 1000,
        cost: 10.2,
        ttftP50: 1800,
        sampleInsufficient: false,
      },
      {
        model: 'claude-sonnet-4.5',
        provider: 'anthropic',
        sessions: 8,
        messages: 420,
        cost: 6.4,
        ttftP50: 2100,
        sampleInsufficient: false,
      },
    ],
    tools: {
      calls: 12480,
      completed: 12265,
      errors: 214,
      running: 1,
      errorRate: 0.017,
      sources: { newTable: 1120, inline: 11360 },
      byTool: [
        { name: 'bash', calls: 4743, errors: 117, errorRate: 0.025 },
        { name: 'edit', calls: 2746, errors: 26, errorRate: 0.009 },
      ],
      byModel: [],
      byDay: [],
    },
    subagents: {
      sessions: 1536,
      cost: 7.96,
      costShare: 0.22,
      maxDepth: 3,
      topParents: [{ parentId: 'ses_parent1234567890', cost: 1.24, sessions: 3 }],
    },
  }
  return { ...base, ...overrides }
}

/** 含子代理的 30 天快照（与仪表盘口径一致）。 */
export function roiSnapshotAllScope() {
  const base = roiSnapshot()
  return {
    ...base,
    scope: {
      mode: 'all',
      rootSessions: 367,
      subagentSessions: 6352,
      countedSessions: 6719,
      messages: 189362,
    },
    cost: {
      ...base.cost,
      total: 244.49,
      subagent: { amount: 58.47, shareOfAll: 0.24, inScope: true },
    },
  }
}

/** 全部时间 · 主会话：记录值覆盖 27%，应并列推断值。 */
export function roiSnapshotAllRangeRoot() {
  const base = roiSnapshot()
  return {
    ...base,
    window: { range: 'all', startMs: null, endMs: null },
    scope: {
      mode: 'root',
      rootSessions: 367,
      subagentSessions: 6352,
      countedSessions: 367,
      messages: 78150,
    },
    outcomes: {
      recorded: { measured: 98, total: 367 },
      inferred: { measured: 367, total: 367 },
      recordedCounts: { succeeded: 84, failed: 11, interrupted: 3, unfinished: 0 },
      inferredCounts: { succeeded: 334, failed: 12, interrupted: 3, unfinished: 18 },
    },
    cost: { ...base.cost, total: 186.02, subagent: { amount: 58.47, shareOfAll: 0.24, inScope: false } },
  }
}

/** 纯 v1 库：整页不可用。 */
export function roiSnapshotUnavailable() {
  return roiSnapshot({
    unavailable: [
      {
        metric: 'page',
        reason: 'ROI 指标依赖 OpenCode v2 数据；当前库为旧版格式',
      },
    ],
  })
}

export const SESSION_PAGE = {
  rows: [
    {
      sessionId: 'ses_abc123',
      title: '重构存储层错误处理',
      lastActiveMs: 1_796_700_000_000,
      outcome: 'failed',
      outcomeSource: 'recorded',
      ttftMs: 2100,
      totalMs: 38000,
      cost: 1.42,
      messages: 64,
      errors: 9,
      toolCalls: 31,
    },
  ],
  total: 1,
}
