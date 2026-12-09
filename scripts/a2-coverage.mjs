#!/usr/bin/env node
/**
 * A2 覆盖率 spike（只读）。
 *
 * 量化 event(message.part.updated.1) 与 session_message.data.content[] 的
 * 覆盖关系，为“未来是否可清理 event inline 备份”提供证据。
 *
 * 约束：只读 SELECT；不修改真实库；不输出真实会话标题/路径/成本。
 *
 * 用法：
 *   OPENCODE_W_TEST_DB=/path/to/opencode.db node --experimental-sqlite scripts/a2-coverage.mjs --out /tmp/a2-coverage.md
 */
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const dbPath = (process.env.OPENCODE_W_TEST_DB ?? '').trim()
if (!dbPath) {
  console.error('ERROR: 需要 OPENCODE_W_TEST_DB 指向真实 opencode.db')
  process.exit(1)
}
if (!existsSync(dbPath) || !statSync(dbPath).isFile()) {
  console.error(`ERROR: 需要 OPENCODE_W_TEST_DB 指向真实 opencode.db（不可读: ${dbPath}）`)
  process.exit(1)
}

const outIdx = process.argv.indexOf('--out')
const outPath = outIdx >= 0 ? (process.argv[outIdx + 1] ?? '').trim() : ''
if (outIdx >= 0 && !outPath) {
  console.error('ERROR: --out 需要一个路径参数')
  process.exit(1)
}

const db = new DatabaseSync(dbPath, { readOnly: true })

function n(v) {
  return Number(v ?? 0)
}

function addBucket(map, bucket, type, count, bytes) {
  const key = `${bucket}\0${type || '(null)'}`
  const cur = map.get(key) || { bucket, type: type || '(null)', count: 0, bytes: 0 }
  cur.count += count
  cur.bytes += bytes
  map.set(key, cur)
}

function pct(num, den) {
  if (!den) return '0.00%'
  return ((num / den) * 100).toFixed(2) + '%'
}

function tableSection(title, rows, totals) {
  const lines = []
  lines.push(`## ${title}`)
  lines.push('')
  lines.push('| part.type | count | bytes | count占比 | bytes占比 |')
  lines.push('|---|---:|---:|---:|---:|')
  const sorted = [...rows].sort((a, b) => b.bytes - a.bytes || b.count - a.count || a.type.localeCompare(b.type))
  for (const r of sorted) {
    lines.push(`| ${r.type} | ${r.count} | ${r.bytes} | ${pct(r.count, totals.count)} | ${pct(r.bytes, totals.bytes)} |`)
  }
  lines.push(`| **合计** | **${totals.count}** | **${totals.bytes}** | 100.00% | 100.00% |`)
  lines.push('')
  return lines.join('\n')
}

// --- Pass A: NULL part.id rows (cannot be deduped by part.id) ---
const nullId = db
  .prepare(
    `SELECT COUNT(*) AS count, COALESCE(SUM(octet_length(data)), 0) AS bytes
     FROM event
     WHERE type = 'message.part.updated.1'
       AND json_extract(data, '$.part.id') IS NULL`,
  )
  .get()
const nullIdCount = n(nullId?.count)
const nullIdBytes = n(nullId?.bytes)

// --- Pass B: deduped event parts (non-null part.id, MAX(seq) per part.id) ---
const deduped = db
  .prepare(
    `SELECT part_id, message_id, type, call_id, bytes
     FROM (
       SELECT
         json_extract(data, '$.part.id') AS part_id,
         json_extract(data, '$.part.messageID') AS message_id,
         json_extract(data, '$.part.type') AS type,
         json_extract(data, '$.part.callID') AS call_id,
         octet_length(data) AS bytes,
         ROW_NUMBER() OVER (
           PARTITION BY json_extract(data, '$.part.id')
           ORDER BY seq DESC
         ) AS rn
       FROM event
       WHERE type = 'message.part.updated.1'
         AND json_extract(data, '$.part.id') IS NOT NULL
     )
     WHERE rn = 1`,
  )
  .all()

// --- Pass C: build session_message content index ---
// toolKeys: exact match by (messageID, callID)
// typeCounts: per (messageID, type) content item count for order/count matching
// knownMessages: message IDs that exist (any type) so we can distinguish
//                 "message missing" from "content item missing".
const toolKeys = new Set()
const typeCounts = new Map()
const knownMessages = new Set()

const msgIter = db
  .prepare(
    `SELECT id, type, json_extract(data, '$.content') AS content_json
     FROM session_message`,
  )
  .iterate()

for (const row of msgIter) {
  const msgId = row.id
  if (typeof msgId === 'string' && msgId) knownMessages.add(msgId)
  if (row.type !== 'assistant') continue
  const cj = row.content_json
  if (typeof cj !== 'string' || !cj) continue
  let content
  try {
    content = JSON.parse(cj)
  } catch {
    continue
  }
  if (!Array.isArray(content)) continue
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const t = typeof item.type === 'string' ? item.type : ''
    if (!t) continue
    const tcKey = `${msgId}\0${t}`
    typeCounts.set(tcKey, (typeCounts.get(tcKey) || 0) + 1)
    if (t === 'tool') {
      const callId = item.callID ?? item.call_id ?? item.id
      if (typeof callId === 'string' && callId) {
        toolKeys.add(`${msgId}\0${callId}`)
      }
    }
  }
}

// --- Classify deduped parts ---
const buckets = new Map() // key -> {bucket,type,count,bytes}
// order-match consumption counters for (messageID,type)
const consumed = new Map()

let matchedCount = 0
let matchedBytes = 0
let unknownCount = 0
let unknownBytes = 0
let eventOnlyCount = 0
let eventOnlyBytes = 0

for (const p of deduped) {
  const type = typeof p.type === 'string' && p.type ? p.type : '(null)'
  const messageId = typeof p.message_id === 'string' ? p.message_id : ''
  const callId = typeof p.call_id === 'string' ? p.call_id : ''
  const bytes = n(p.bytes)

  let bucket
  if (!messageId) {
    bucket = 'unknown'
  } else if (type === 'tool') {
    if (callId && toolKeys.has(`${messageId}\0${callId}`)) {
      bucket = 'matched'
    } else if (!callId) {
      // tool without callID: cannot align confidently
      bucket = 'unknown'
    } else if (!knownMessages.has(messageId)) {
      bucket = 'event_only'
    } else {
      bucket = 'event_only'
    }
  } else {
    // text/reasoning/other: (messageID,type) order/count alignment.
    const tcKey = `${messageId}\0${type}`
    const available = typeCounts.get(tcKey) || 0
    const used = consumed.get(tcKey) || 0
    if (available > used) {
      consumed.set(tcKey, used + 1)
      bucket = 'matched'
    } else if (!knownMessages.has(messageId)) {
      bucket = 'event_only'
    } else {
      bucket = 'event_only'
    }
  }

  addBucket(buckets, bucket, type, 1, bytes)
  if (bucket === 'matched') {
    matchedCount += 1
    matchedBytes += bytes
  } else if (bucket === 'unknown') {
    unknownCount += 1
    unknownBytes += bytes
  } else {
    eventOnlyCount += 1
    eventOnlyBytes += bytes
  }
}

// NULL part.id rows are unknown (cannot dedupe/align).
if (nullIdCount > 0) {
  addBucket(buckets, 'unknown', '(null_part_id)', nullIdCount, nullIdBytes)
  unknownCount += nullIdCount
  unknownBytes += nullIdBytes
}

const totalCount = matchedCount + unknownCount + eventOnlyCount
const totalBytes = matchedBytes + unknownBytes + eventOnlyBytes

function rowsFor(bucket) {
  return [...buckets.values()].filter((r) => r.bucket === bucket)
}
function totalsFor(bucket) {
  const rows = rowsFor(bucket)
  return {
    count: rows.reduce((a, r) => a + r.count, 0),
    bytes: rows.reduce((a, r) => a + r.bytes, 0),
  }
}

const now = new Date().toISOString()
const lines = []
lines.push('# v1.6 A2 覆盖率矩阵（spike）')
lines.push('')
lines.push(`> 生成时间：${now}`)
lines.push('> 数据源：`OPENCODE_W_TEST_DB` 指向的 SQLite（只读查询，未修改）。')
lines.push("> 口径：仅统计 `event.type = 'message.part.updated.1'`；按 `part.id` 取 `MAX(seq)` 去重。")
lines.push('')
lines.push('## 方法与去重规则')
lines.push('')
lines.push("- 去重：`json_extract(data,'$.part.id')` 分组取 `MAX(seq)`，回连得到该 seq 的 event 行；唯一字节口径为该行 `octet_length(data)`。")
lines.push('- `part.id IS NULL`：无法按 part 去重/对齐，单独计入 `无法判定(unknown)`，不丢弃。')
lines.push('- 跨源匹配对象：`session_message`（按 `id` 对应 event `part.messageID`；取 `data.content[]`）。')
lines.push('- `tool`：优先用 `event.part.callID` 与 `session_message.content[].id/callID/call_id` 精确匹配。')
lines.push('- `text/reasoning`：按 `(messageID,type)` 同类型顺序/计数对齐（先到先匹配）；无法证明同一内容块时不算已覆盖。')
lines.push('- 其他类型：按 `(messageID,type)` 同类型计数对齐（保守）。')
lines.push('- 分档：`已匹配(matched)` = 在 session_message content 中找到对应项；`无法判定(unknown)` = 缺关键字段或无法对齐；`无 inline 备份(event_only)` = 未找到对应 content 项。')
lines.push('- 约束：**无法判定不得算已覆盖**。本报告仅作证据，不作为删除依据。')
lines.push('')
lines.push('## 覆盖率矩阵')
lines.push('')
lines.push('| 档位 | count | bytes | count占比 | bytes占比 |')
lines.push('|---|---:|---:|---:|---:|')
lines.push(`| 已匹配 (matched) | ${matchedCount} | ${matchedBytes} | ${pct(matchedCount, totalCount)} | ${pct(matchedBytes, totalBytes)} |`)
lines.push(`| 无法判定 (unknown) | ${unknownCount} | ${unknownBytes} | ${pct(unknownCount, totalCount)} | ${pct(unknownBytes, totalBytes)} |`)
lines.push(`| 无 inline 备份 (event_only) | ${eventOnlyCount} | ${eventOnlyBytes} | ${pct(eventOnlyCount, totalCount)} | ${pct(eventOnlyBytes, totalBytes)} |`)
lines.push(`| **合计（去重后 + NULL part.id）** | **${totalCount}** | **${totalBytes}** | 100.00% | 100.00% |`)
lines.push('')
lines.push(`- 去重后非 NULL part.id 数：${deduped.length}`)
lines.push(`- NULL part.id 原始行数：${nullIdCount}（bytes=${nullIdBytes}）`)
lines.push(`- session_message 总行数（含 user/assistant）：${knownMessages.size}`)
lines.push('')

lines.push(tableSection('已匹配 (matched)', rowsFor('matched'), totalsFor('matched')))
lines.push(tableSection('无法判定 (unknown)', rowsFor('unknown'), totalsFor('unknown')))
lines.push(tableSection('无 inline 备份 (event_only)', rowsFor('event_only'), totalsFor('event_only')))

lines.push('## 结论（Go/No-Go 证据）')
lines.push('')
lines.push('- 本矩阵用于回答“event inline 备份是否**理论上**可被 session_message 覆盖”。')
lines.push('- **v1.6 不据此删除任何 event 数据**；只有当 `已匹配` 对目标类型达到足够高覆盖且 `无法判定` 可解释/可接受时，才考虑后续独立版本评估清理。')
lines.push('- 任何 `无法判定` 不得计入已覆盖；清理前必须有逐类型样本复核与回滚方案。')
lines.push('')

const out = lines.join('\n') + '\n'
if (outPath) {
  writeFileSync(outPath, out, 'utf8')
  console.error(`OK: wrote ${outPath}`)
} else {
  process.stdout.write(out)
}

db.close()
