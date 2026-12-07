#!/usr/bin/env node
/**
 * 上游 OpenCode DB 兼容巡检（只读）。
 *
 * 目标是判断「内容块现在落在哪里」，把「应用读不到」与「数据本来就没有」
 * 区分开（ADR 0012：只读、不写库、不做自动纠错）。检查项与 Rust 侧
 * `compat/compat_report.rs` 的 C2–C6 同口径，但不依赖应用运行时：
 *
 * - 无 `session_part`（2026-10-29 之前创建的 v2 库）：内联 `content[]` 是
 *   唯一内容源。近 7 天有内容 → 正常旧格式（exit 0）；有 assistant 消息但
 *   `content[]` 全空 → 异常（exit 1，可能数据缺失或迁移中）。
 * - 有 `session_part`：近 7 天 `content[]` 是否为空 + part 近窗行数 → 内容源；
 *   C5（content 空且 part 无行）为高危；C6 采样 1–5 条块形状（只看 `type`）。
 *
 * 边界：
 * - 只执行 SELECT / PRAGMA / COUNT / GROUP BY / LIMIT 采样；
 * - 不输出任何消息正文：C6 只读取块的 `type` 字段，其余字段一律丢弃；
 * - 全部取值参数化，表名来自编译期常量；只读打开，不建索引、不写库。
 *
 * 输出 JSON 字段保持稳定：check / status / reason / db / table / readOnly /
 * contentSource / warnings / exitCode / windowDays，另附计数类诊断字段。
 * `status` 取值：healthy（健康）/ legacy（旧格式正常）/ unhealthy（异常）/
 * skipped（跳过）；`warnings` 结构与 Rust `CompatWarning` 一致。
 *
 * 退出码：0 健康或旧格式正常；1 异常；2 跳过。
 *
 * 测试夹具可用 `OPENCODE_DB_NOW_MS` 覆盖「当前时间」，让固定时间线的 `.db`
 * 夹具也能被断言；生产不设置时使用 `Date.now()`，不改变判定语义。
 */
import { existsSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const TABLE = 'session_part'
const EXIT = { OK: 0, ERROR: 1, SKIPPED: 2 }
/** 采样窗口固定 7 天，与仪表盘默认窗口解耦（设计 §3）。 */
const WINDOW_DAYS = 7
const WINDOW_MS = WINDOW_DAYS * 24 * 60 * 60 * 1000
/** 当前时间：测试可用 `OPENCODE_DB_NOW_MS` 固定，生产用真实时钟。 */
const NOW_MS = Number(process.env.OPENCODE_DB_NOW_MS) || Date.now()
/** 读路径只依赖这三列（C8）；`type` 仅用于巡检计数，缺失不算读路径不可用。 */
const REQUIRED_PART_COLUMNS = ['message_id', 'ordinal', 'data']
const KNOWN_BLOCK_TYPES = new Set(['text', 'reasoning', 'tool'])
/** 稳定错误码，与 Rust `compat_report.rs` 保持一致，便于用户反馈。 */
const CODE = {
  MISSING_CONTENT_EMPTY: 'COMPAT_SESSION_PART_MISSING_CONTENT_EMPTY',
  SHAPE_CHANGED: 'COMPAT_SESSION_PART_SHAPE_CHANGED',
  COLUMNS_MISSING: 'COMPAT_SESSION_PART_COLUMNS_MISSING',
}

const dbPath = (process.env.OPENCODE_DB_PATH ?? '').trim()

function warning(code, severity, message, hint) {
  return { code, severity, message, hint }
}

function emit(status, reason, exitCode, contentSource, warnings, extra) {
  console.log(
    JSON.stringify({
      check: 'upstream-db-compat',
      status,
      reason,
      db: dbPath ? 'configured' : 'not-configured',
      table: TABLE,
      readOnly: true,
      contentSource,
      warnings,
      exitCode,
      windowDays: WINDOW_DAYS,
      ...extra,
    }),
  )
  process.exitCode = exitCode
}

function skipped(reason, extra = {}) {
  emit('skipped', reason, EXIT.SKIPPED, 'unknown', [], extra)
}

function unhealthy(reason, extra = {}, contentSource = 'unknown', warnings = []) {
  emit('unhealthy', reason, EXIT.ERROR, contentSource, warnings, extra)
}

function healthy(reason, contentSource, warnings, extra = {}) {
  emit('healthy', reason, EXIT.OK, contentSource, warnings, extra)
}

/** 旧 v2 库的正常形态：没有 session_part，内容在内联 content[]。 */
function legacy(reason, extra = {}) {
  emit('legacy', reason, EXIT.OK, 'inline', [], extra)
}

function tableExists(db, name) {
  return Boolean(
    db
      .prepare("SELECT 1 AS present FROM main.sqlite_master WHERE type = 'table' AND name = ?")
      .get(name),
  )
}

function columnNames(db, table) {
  // 表名来自编译期常量 TABLE，不拼接外部输入。
  return db
    .prepare(`PRAGMA main.table_info("${table}")`)
    .all()
    .map((row) => row.name)
}

/** 近 7 天是否存在 assistant 消息（判断「没有数据」与「数据为空」）。 */
function hasRecentAssistantMessage(db, since) {
  return Boolean(
    db
      .prepare(
        'SELECT 1 AS present FROM main.session_message \
         WHERE type = \'assistant\' AND time_created >= ?1 LIMIT 1',
      )
      .get(since),
  )
}

/**
 * C3：近 7 天内联 content[] 的采样。
 *
 * 用 LIMIT 1 而不是全窗聚合：命中通常发生在最新几条消息上，保持 < 100ms 预算。
 * `json_valid` 前置保护：坏 JSON 视为「不满足条件」，不让整次巡检报错。
 */
function sampleInlineContent(db, since, empty) {
  const predicate = empty ? '= 0' : '> 0'
  return Boolean(
    db
      .prepare(
        `SELECT 1 AS present FROM main.session_message \
         WHERE type = 'assistant' AND time_created >= ?1 \
           AND json_valid(data) AND json_array_length(data, '$.content') ${predicate} \
         LIMIT 1`,
      )
      .get(since),
  )
}

/** C4：近 7 天 session_part 行数（JOIN 走消息时间索引 + part 主键）。 */
function countRecentPartRows(db, since) {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS count FROM main.session_part sp \
       JOIN main.session_message sm ON sm.id = sp.message_id \
       WHERE sm.time_created >= ?1',
    )
    .get(since)
  return Number(row.count)
}

/** 全表 type 计数（自 1.4.1 起的既有字段，语义不变）。 */
function readTypeCounts(db) {
  const counts = {}
  const rows = db
    .prepare('SELECT type, COUNT(*) AS count FROM main.session_part GROUP BY type ORDER BY type')
    .all()
  for (const row of rows) counts[String(row.type)] = Number(row.count)
  return counts
}

/** 近窗 type 计数：确认新格式写入的块类型分布。 */
function readRecentTypeCounts(db, since) {
  const counts = {}
  const rows = db
    .prepare(
      'SELECT sp.type AS type, COUNT(*) AS count FROM main.session_part sp \
       JOIN main.session_message sm ON sm.id = sp.message_id \
       WHERE sm.time_created >= ?1 GROUP BY sp.type ORDER BY sp.type',
    )
    .all(since)
  for (const row of rows) counts[String(row.type)] = Number(row.count)
  return counts
}

/**
 * C6：采样 1–5 条 `session_part.data`，只看块的 `type`。
 *
 * 优先近窗采样；近窗没有 part 行时回退全表（长期不活跃用户也能发现形状漂移）。
 * `data` 的其余字段解析后立即丢弃，绝不进入输出。
 */
function sampleBlockTypes(db, since) {
  const sql =
    'SELECT sp.data AS data FROM main.session_part sp \
     JOIN main.session_message sm ON sm.id = sp.message_id \
     WHERE sm.time_created >= ?1 \
     ORDER BY sm.time_created DESC, sp.ordinal ASC LIMIT 5'
  let scope = 'recent'
  let rows = db.prepare(sql).all(since)
  if (rows.length === 0) {
    scope = 'all'
    rows = db
      .prepare(
        'SELECT data FROM main.session_part ORDER BY time_created DESC, ordinal ASC LIMIT 5',
      )
      .all()
  }

  const types = new Set()
  let invalid = 0
  for (const row of rows) {
    let block
    try {
      block = JSON.parse(String(row.data))
    } catch {
      invalid += 1
      continue
    }
    if (block && typeof block.type === 'string' && block.type.length > 0) {
      types.add(block.type)
    } else {
      invalid += 1
    }
  }

  const distinct = [...types].sort()
  return {
    scope: rows.length === 0 ? 'none' : scope,
    sampledRows: rows.length,
    distinct,
    unknown: distinct.filter((type) => !KNOWN_BLOCK_TYPES.has(type)),
    invalid,
  }
}

/**
 * 内容源判定（与 Rust `compat_report::inspect` 同口径，但区分「两代并存」）。
 *
 * - 全库没有 part 行：内容仍在内联 content[]（旧库）或无从判断（unknown）；
 * - 两代样本都存在：mixed（升级窗口内常见）；
 * - 只有空 content[]：sessionPart（新格式写入中）；
 * - 有 part 行但近窗无样本：sessionPart，不误报 inline。
 */
function contentSourceOf({ anyPartRows, inlineEmpty, inlineHasContent }) {
  if (!anyPartRows) return inlineHasContent ? 'inline' : 'unknown'
  if (inlineEmpty && inlineHasContent) return 'mixed'
  if (inlineEmpty) return 'sessionPart'
  if (inlineHasContent) return 'mixed'
  return 'sessionPart'
}

const CONTENT_SOURCE_REASON = {
  inline: 'session_part 为空表，内容仍在内联 content[]',
  sessionPart: '新格式：内容在 session_part，内联 content[] 为空',
  mixed: '混合格式：内联 content[] 与 session_part 均有内容',
  unknown: '内容源无法判定',
}

function main() {
  if (!dbPath) return skipped('OPENCODE_DB_PATH 未配置')
  let stat
  try {
    if (!existsSync(dbPath)) return skipped('OPENCODE_DB_PATH 指向的文件不存在')
    stat = statSync(dbPath)
  } catch (error) {
    return unhealthy('无法访问 OPENCODE_DB_PATH', {
      errorType: error?.code ?? error?.name ?? 'Error',
    })
  }
  if (!stat.isFile()) return skipped('OPENCODE_DB_PATH 不是文件')

  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })

    // 巡检对象是 v2 库；v1 库没有 session_message，属于「不适用」而不是异常。
    if (!tableExists(db, 'session_message')) {
      return skipped('非 v2 库（缺少 session_message 表）')
    }

    const since = NOW_MS - WINDOW_MS
    const hasRecentMessage = hasRecentAssistantMessage(db, since)
    const inlineEmpty = sampleInlineContent(db, since, true)
    const inlineHasContent = sampleInlineContent(db, since, false)

    // C2：无 session_part → 旧 v2 库，内联 content[] 就是唯一内容源。
    if (!tableExists(db, TABLE)) {
      const extra = {
        hasSessionPart: false,
        hasRecentAssistantMessage: hasRecentMessage,
        recentInlineEmpty: inlineEmpty,
        recentInlineHasContent: inlineHasContent,
        recentPartRows: 0,
      }
      if (inlineHasContent) {
        return legacy('无 session_part 表：旧格式内联 content[] 有内容', extra)
      }
      if (!hasRecentMessage) {
        // 近 7 天没有任何 assistant 消息：无法判断，跳过而不是误报异常。
        return skipped('无 session_part 表，近 7 天没有 assistant 消息，无法判断内容源', extra)
      }
      return unhealthy(
        '无 session_part 表，近 7 天内联 content[] 为空',
        extra,
        'unknown',
        [
          warning(
            CODE.MISSING_CONTENT_EMPTY,
            'high',
            '近 7 天的会话正文既不在内联 content[]，也没有 session_part 表',
            '可能上游正在迁移或数据缺失，请稍后重试或反馈 OpenCode 版本',
          ),
        ],
      )
    }

    // C8：读路径依赖 message_id / ordinal / data。
    const columns = columnNames(db, TABLE)
    const missingColumns = REQUIRED_PART_COLUMNS.filter((name) => !columns.includes(name))
    const hasTypeColumn = columns.includes('type')

    const rowCount = Number(db.prepare('SELECT COUNT(*) AS count FROM main.session_part').get().count)
    const recentPartRows = countRecentPartRows(db, since)
    const typeCounts = hasTypeColumn ? readTypeCounts(db) : {}
    const recentTypeCounts = hasTypeColumn ? readRecentTypeCounts(db, since) : {}

    const diagnostics = {
      hasSessionPart: true,
      rowCount,
      typeCounts,
      hasRecentAssistantMessage: hasRecentMessage,
      recentInlineEmpty: inlineEmpty,
      recentInlineHasContent: inlineHasContent,
      recentPartRows,
      recentTypeCounts,
    }

    if (missingColumns.length > 0) {
      return unhealthy(
        `session_part 缺少读取必需的列（${missingColumns.join('/')}）`,
        { ...diagnostics, missingColumns },
        'unknown',
        [
          warning(
            CODE.COLUMNS_MISSING,
            'high',
            'session_part 缺少读取必需的列（message_id/ordinal/data）',
            '请升级 OpenCode-W，或反馈当前 OpenCode 版本',
          ),
        ],
      )
    }

    const warnings = []

    // C5：content=[] 且近窗 part 无行 → 高危（内容既不在内联也不在 part）。
    if (inlineEmpty && recentPartRows === 0) {
      warnings.push(
        warning(
          CODE.MISSING_CONTENT_EMPTY,
          'high',
          '近期会话正文既不在内联 content[]，也不在 session_part',
          '可能上游正在迁移，请稍后重试或反馈 OpenCode 版本',
        ),
      )
    }

    // C6：采样块形状，只看 type，不看正文。
    const sample = sampleBlockTypes(db, since)
    if (sample.unknown.length > 0 || sample.invalid > 0) {
      warnings.push(
        warning(
          CODE.SHAPE_CHANGED,
          'warn',
          'session_part 的内容块形状与预期不同，部分内容可能无法显示',
          '请升级 OpenCode-W 或反馈当前 OpenCode 版本',
        ),
      )
    }

    // 内容源判定：以「全库是否存在 part 行」为基准，7 天采样区分 Inline / SessionPart / Mixed。
    // 与 Rust `compat_report::inspect` 同口径：长期不活跃用户（近窗无样本）不误报 Inline。
    const anyPartRows = rowCount > 0
    const contentSource = contentSourceOf({ anyPartRows, inlineEmpty, inlineHasContent })

    const extra = {
      ...diagnostics,
      sampledBlockTypes: sample.distinct,
      sampleScope: sample.scope,
      sampledRows: sample.sampledRows,
    }

    if (warnings.some((item) => item.severity === 'high')) {
      return unhealthy(
        '近期内容源异常：内联 content[] 为空且 session_part 近窗无行',
        extra,
        contentSource,
        warnings,
      )
    }

    return healthy(CONTENT_SOURCE_REASON[contentSource], contentSource, warnings, extra)
  } catch (error) {
    unhealthy('巡检执行失败', { errorType: error?.code ?? error?.name ?? 'Error' })
  } finally {
    try {
      db?.close()
    } catch {
      // 只读巡检已输出结论，关闭失败不改变退出码。
    }
  }
}

main()
