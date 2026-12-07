//! display-only event 适配器：补齐只存在于冻结 v1 `event` 日志里的 5 种 Part。
//!
//! 背景（ADR 0014）：v2 的 `session_part` / 内联 `content[]` 实际只有
//! `text` / `reasoning` / `tool`；`step-start`、`step-finish`、`file`、`agent`、
//! `compaction` 只写在冻结的 v1 `event` 日志里。本模块**只读** event，并且
//! 只服务消息详情展示：
//!
//! - 只挂 `compat::messages::detail`；不进入统计、搜索、待办、fork、清理、
//!   消息列表预览；
//! - 不读 `text` / `reasoning` / `tool` 载荷（这三类以 `session_part` /
//!   内联为准，event 只是旧快照，覆盖新内容会出错）；
//! - 无 `event` 表 / 无数据时返回 `None`，行为与接入前逐字段一致。
//!
//! 取数与合并规则：
//! 1. 按 `aggregate_id + type='message.part.updated.1'` 查询（走
//!    `event_aggregate_type_seq_idx`，禁止按 message 全库扫描）；
//! 2. 同一 `part.id` 取**最大 seq** 作为最终内容、**最小 seq** 作为位置；
//! 3. 只保留 `message_id ∈ session_message` 的消息，避免复活已删除内容；
//! 4. 与内容块做「位置补丁」：插入位置 = 该位置之前的内容块数量；
//!    assistant 消息若内容块数量对不上则放弃补丁（不猜、不 panic）；
//! 5. 展示时间用 event `data.time`（顶层，毫秒），因为 5 种补充类型的
//!    `part.time` 普遍缺失。
//!
//! 缓存与并发：
//! - 会话级骨架缓存（`session_id → 消息索引`），TTL + `db::open/close` 失效；
//! - **single-flight**：同一会话只会有一个线程在构建，其余线程等待后复用结果，
//!   避免并发详情页对同一会话重复全量扫描；
//! - 构建失败写短 TTL 否定缓存，避免每条详情都重试并刷 warn；
//! - 全局行数 + 载荷字节双预算，防止多个超大会话把内存吃满。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use crate::commands::messages::PartDTOOut;
use crate::models::dto::PartTimeRange;

use super::part_shape::{self, PartMeta};

/// event 表名（编译期常量，不拼接任何外部输入）。
const EVENT_TABLE: &str = "main.event";
/// event 日志里 Part 更新事件的类型。
const PART_EVENT_TYPE: &str = "message.part.updated.1";
/// 只补这 5 种 event 独有类型。
const PATCH_TYPES: [&str; 5] = ["step-start", "step-finish", "file", "agent", "compaction"];
/// 与 session_part / 内联内容块一一对应的类型（用于位置对齐）。
const CONTENT_TYPES: [&str; 3] = ["text", "reasoning", "tool"];
/// 成功骨架的缓存 TTL。
const CACHE_TTL: Duration = Duration::from_secs(300);
/// 构建失败后的否定缓存 TTL：失败通常来自 event 结构不兼容（表/列缺失），
/// 短 TTL 内不重复重试，也不再重复 warn。
const FAILURE_TTL: Duration = Duration::from_secs(30);
/// 最多缓存的会话数（会话级 LRU 的简化版：超限先清过期、再淘汰最先过期）。
const CACHE_MAX_SESSIONS: usize = 16;
/// 全局骨架行数预算，避免多个超大会话把内存吃满。
///
/// 设计稿写的是「只缓存事件量 < 20k 的会话，超限走直查」。这里改成
/// **全局行预算**：骨架只存 `(min_seq, payload_seq, part_id, type, time)`
/// 这类定位信息（单行约几十字节），200k 行也只占几 MB；而「超限直查」会让
/// 一个 59k 行的会话在每翻一页时被扫描 50 次，反而违反「单页 1 次 event
/// 查询 / 最坏会话 ≤ 800ms」的验收目标。大载荷（例如 2MB 的 file data URL）
/// 仍按 `MAX_CACHED_PAYLOAD_BYTES` 排除在缓存之外，展示时按 seq 惰性回查。
const CACHE_MAX_ROWS: usize = 200_000;
/// 缓存载荷的累计字节预算（只统计进入缓存的 payload JSON 文本长度，
/// 用于兜住「行数不多但载荷很大」的理论极端）。
const CACHE_MAX_BYTES: usize = 32 * 1024 * 1024;
/// 单条载荷超过该字节数就不进缓存（真库有 2MB+ 的 `file.url` data URI），
/// 展示时按 seq 惰性回查。
const MAX_CACHED_PAYLOAD_BYTES: usize = 64 * 1024;

/// 上游是否提供 `event` 表（能力探测，只读 `main.sqlite_master`）。
pub fn has_event(conn: &Connection) -> bool {
    super::table_exists(conn, "event").unwrap_or(false)
}

/// 单个 event Part 的骨架 + 最终载荷。
struct EventPatch {
    part_type: String,
    part_id: String,
    /// 首次出现的 seq：决定插入位置。
    min_seq: i64,
    /// 最后一次更新的 seq：惰性回查载荷时使用。
    payload_seq: i64,
    /// event 顶层 `data.time`（毫秒）；`part.time` 在 5 种类型上普遍缺失。
    time_ms: Option<i64>,
    /// 最终载荷；超过缓存上限时为 `None`，展示时按 `payload_seq` 回查。
    payload: Option<Value>,
}

/// 单条消息的 event 索引。
pub struct MessageEventParts {
    /// 该消息内容块（text/reasoning/tool）首次出现的 seq，升序。
    /// 只用于计算插入位置与对齐校验，不包含任何载荷。
    content_first_seqs: Vec<i64>,
    /// 5 种补充类型，按 `min_seq` 升序。
    patches: Vec<EventPatch>,
}

impl MessageEventParts {
    /// event 是否已经提供该消息的 `step-finish`（用于抑制合成 step-finish）。
    pub fn has_step_finish(&self) -> bool {
        self.patches
            .iter()
            .any(|patch| patch.part_type == "step-finish")
    }

    /// event 侧内容块数量是否与 `session_part` / 内联块一致。
    ///
    /// 不一致时 `apply` 会整体放弃补丁；消息详情据此决定是否保留合成
    /// step-finish，避免「补丁被放弃 + 合成被抑制」导致步骤尾缺失。
    pub fn matches_content_blocks(&self, content_block_count: usize) -> bool {
        self.content_first_seqs.len() == content_block_count
    }
}

/// 一个会话的 event 骨架。
pub struct SessionIndex {
    db_path: Option<String>,
    expires_at: Instant,
    rows: usize,
    /// 进入缓存的 payload JSON 文本长度合计（预算用，近似内存占用）。
    bytes: usize,
    messages: HashMap<String, MessageEventParts>,
}

impl SessionIndex {
    /// 取某条消息的 event 补丁（不存在时返回 `None`）。
    pub fn message(&self, message_id: &str) -> Option<&MessageEventParts> {
        self.messages.get(message_id)
    }
}

/// 构建失败标记（否定缓存）。
struct Failure {
    db_path: Option<String>,
    expires_at: Instant,
}

#[derive(Default)]
struct Cache {
    entries: HashMap<String, Arc<SessionIndex>>,
    failures: HashMap<String, Failure>,
    /// 正在构建的会话（single-flight 的「占用位」）。
    building: HashSet<String>,
    total_rows: usize,
    total_bytes: usize,
}

/// 进程级缓存状态。
///
/// 单独抽成结构是为了测试可注入：全局缓存是进程级的，多个测试各自的内存库
/// 会复用同一个 `session_id`（且 `conn.path()` 都是 `None`），并行时互相命中/
/// 清空。缓存状态可注入后，测试用独立实例即可完全隔离，不需要串行执行。
struct CacheState {
    inner: Mutex<Cache>,
    ready: Condvar,
    ttl: Duration,
    failure_ttl: Duration,
}

impl Default for CacheState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Cache::default()),
            ready: Condvar::new(),
            ttl: CACHE_TTL,
            failure_ttl: FAILURE_TTL,
        }
    }
}

fn global_cache() -> &'static CacheState {
    static CACHE: OnceLock<CacheState> = OnceLock::new();
    CACHE.get_or_init(CacheState::default)
}

/// 清空骨架缓存。`db::open` / `db::close` 调用：换库后旧会话骨架必须失效。
///
/// 只清结果与失败标记，**不清** `building`：仍在构建的线程结束后自行移除
/// 占用位并唤醒等待者，避免造成同一会话的重复构建。
pub fn invalidate_cache() {
    if let Ok(mut cache) = global_cache().inner.lock() {
        cache.entries.clear();
        cache.failures.clear();
        cache.total_rows = 0;
        cache.total_bytes = 0;
    }
}

/// 取会话级 event 骨架（带缓存与 single-flight）。任何错误都只降级为
/// `None`，不影响详情。
pub fn session_index(conn: &Connection, session_id: &str) -> Option<Arc<SessionIndex>> {
    session_index_in(conn, session_id, global_cache())
}

/// 与 [`session_index`] 相同，但使用调用方提供的缓存状态（测试注入用）。
fn session_index_in(
    conn: &Connection,
    session_id: &str,
    state: &CacheState,
) -> Option<Arc<SessionIndex>> {
    if !has_event(conn) {
        return None;
    }

    let db_path = conn.path().map(str::to_string);

    // 固定获取顺序：先拿 cache lock → 未命中且无人构建时登记 building →
    // 释放锁 → 锁外构建 → 再拿 cache lock 写入并 notify。等待期间只用
    // Condvar 释放/重取同一把锁，不存在第二把锁，因此不会死锁。
    let mut guard = lock_cache(state);
    loop {
        match lookup(&mut guard, session_id, db_path.as_deref()) {
            Lookup::Hit(index) => return Some(index),
            Lookup::Negative => return None,
            Lookup::Miss => {}
        }
        if guard.building.contains(session_id) {
            guard = state
                .ready
                .wait(guard)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            continue;
        }
        guard.building.insert(session_id.to_string());
        break;
    }
    drop(guard);

    #[cfg(test)]
    probe::before_build(session_id);
    // RAII 占用位：即使构建过程中 panic，也会移除 building 并唤醒等待者，
    // 不会让同会话的其它线程永久等待（锁顺序仍只有 cache lock 一把）。
    let _slot = BuildSlot {
        state,
        session_id,
    };
    let built = build_index(conn, session_id);

    let mut guard = lock_cache(state);
    let outcome = match built {
        Ok(mut index) => {
            index.db_path = db_path.clone();
            index.expires_at = Instant::now() + state.ttl;
            let index = Arc::new(index);
            store_locked(&mut guard, session_id, Arc::clone(&index));
            Some(index)
        }
        Err(error) => {
            log::warn!(
                "event 适配器读取失败，{ttl:?} 内不再重试：session={session_id} error={error}",
                ttl = state.failure_ttl
            );
            guard.failures.insert(
                session_id.to_string(),
                Failure {
                    db_path,
                    expires_at: Instant::now() + state.failure_ttl,
                },
            );
            None
        }
    };
    drop(guard);
    outcome
}

/// single-flight 的构建占用位；`Drop` 时释放并唤醒等待者（panic 安全）。
struct BuildSlot<'a> {
    state: &'a CacheState,
    session_id: &'a str,
}

impl Drop for BuildSlot<'_> {
    fn drop(&mut self) {
        let mut guard = lock_cache(self.state);
        guard.building.remove(self.session_id);
        drop(guard);
        self.state.ready.notify_all();
    }
}

fn lock_cache(state: &CacheState) -> std::sync::MutexGuard<'_, Cache> {
    state
        .inner
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

enum Lookup {
    Hit(Arc<SessionIndex>),
    /// 命中「构建失败」的否定缓存：直接按无 event 处理，不重试。
    Negative,
    Miss,
}

fn lookup(cache: &mut Cache, session_id: &str, db_path: Option<&str>) -> Lookup {
    let now = Instant::now();

    if let Some(entry) = cache.entries.get(session_id) {
        if entry.expires_at > now && entry.db_path.as_deref() == db_path {
            return Lookup::Hit(Arc::clone(entry));
        }
        if let Some(removed) = cache.entries.remove(session_id) {
            cache.total_rows = cache.total_rows.saturating_sub(removed.rows);
            cache.total_bytes = cache.total_bytes.saturating_sub(removed.bytes);
        }
    }

    if let Some(failure) = cache.failures.get(session_id) {
        if failure.expires_at > now && failure.db_path.as_deref() == db_path {
            return Lookup::Negative;
        }
        cache.failures.remove(session_id);
    }

    Lookup::Miss
}

fn store_locked(cache: &mut Cache, session_id: &str, index: Arc<SessionIndex>) {
    // 过期条目先清掉（TTL 语义），再按预算淘汰：先丢已过期的，仍超限时丢
    // 最早过期的条目。这里不做精确 LRU，同一页详情通常只命中 1~2 个会话。
    let now = Instant::now();
    cache.entries.retain(|_, entry| entry.expires_at > now);
    cache.total_rows = cache.entries.values().map(|entry| entry.rows).sum();
    cache.total_bytes = cache.entries.values().map(|entry| entry.bytes).sum();
    cache.failures.retain(|_, failure| failure.expires_at > now);

    // 空索引只做「否定缓存」，不值得为它淘汰一个真实会话。
    if index.rows == 0 && index.bytes == 0 && cache.entries.len() >= CACHE_MAX_SESSIONS {
        return;
    }

    while !cache.entries.is_empty()
        && (cache.entries.len() >= CACHE_MAX_SESSIONS
            || cache.total_rows + index.rows > CACHE_MAX_ROWS
            || cache.total_bytes + index.bytes > CACHE_MAX_BYTES)
    {
        let Some(victim) = cache
            .entries
            .iter()
            .min_by_key(|(_, entry)| entry.expires_at)
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        if let Some(removed) = cache.entries.remove(&victim) {
            cache.total_rows = cache.total_rows.saturating_sub(removed.rows);
            cache.total_bytes = cache.total_bytes.saturating_sub(removed.bytes);
        }
    }

    cache.total_rows += index.rows;
    cache.total_bytes += index.bytes;
    // 防御性：同一会话若已有旧条目（例如失效后重建与旧结果交错），
    // 先扣掉旧条目的预算，避免累计值漂移。
    if let Some(previous) = cache.entries.remove(session_id) {
        cache.total_rows = cache.total_rows.saturating_sub(previous.rows);
        cache.total_bytes = cache.total_bytes.saturating_sub(previous.bytes);
    }
    cache.entries.insert(session_id.to_string(), index);
    // 成功构建后清掉同会话的失败标记。
    cache.failures.remove(session_id);
}

fn build_index(conn: &Connection, session_id: &str) -> Result<SessionIndex, String> {
    // 已删除消息不能复活：先用一次会话内查询拿到仍然存在的 message id。
    let known = known_messages(conn, session_id)?;

    // 必须读到 text/reasoning/tool 的「首次 seq」才能算出补丁的插入位置；
    // 但 CASE 只对 5 种补充类型取 `$.part` 载荷，因此 59k 条流式内容块只贡献
    // 一个 seq，不会被整体物化（不读它们的 text/tool 载荷）。
    let sql = format!(
        "SELECT seq, \
                json_extract(data, '$.part.id') AS part_id, \
                json_extract(data, '$.part.type') AS part_type, \
                json_extract(data, '$.part.messageID') AS message_id, \
                json_extract(data, '$.time') AS time_ms, \
                CASE WHEN json_extract(data, '$.part.type') IN \
                     ('step-start','step-finish','file','agent','compaction') \
                     THEN json_extract(data, '$.part') END AS payload \
         FROM {EVENT_TABLE} \
         WHERE aggregate_id = ?1 AND type = ?2 \
         ORDER BY seq ASC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query(rusqlite::params![session_id, PART_EVENT_TYPE])
        .map_err(|e| e.to_string())?;

    let mut row_count = 0usize;
    let mut content_first: HashMap<(String, String), i64> = HashMap::new();
    let mut patch_acc: HashMap<(String, String), (EventPatch, i64)> = HashMap::new();

    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        row_count += 1;
        let seq: i64 = row.get(0).map_err(|e| e.to_string())?;
        let part_id: Option<String> = row.get(1).map_err(|e| e.to_string())?;
        let part_type: Option<String> = row.get(2).map_err(|e| e.to_string())?;
        let message_id: Option<String> = row.get(3).map_err(|e| e.to_string())?;
        let time_ms: Option<i64> = row.get(4).map_err(|e| e.to_string())?;

        let (Some(part_id), Some(part_type), Some(message_id)) =
            (part_id, part_type, message_id)
        else {
            continue;
        };
        if !known.contains(&message_id) {
            continue;
        }

        if CONTENT_TYPES.contains(&part_type.as_str()) {
            // 行按 seq 升序：第一次见到就是最小 seq。
            content_first
                .entry((message_id, part_id))
                .or_insert(seq);
            continue;
        }
        if !PATCH_TYPES.contains(&part_type.as_str()) {
            // patch / snapshot / subtask / retry 不在 display-only 补丁范围。
            continue;
        }

        let payload_text: Option<String> = row.get(5).map_err(|e| e.to_string())?;
        let payload = payload_text.and_then(|text| {
            // 大载荷（例如 2MB 的 file data URI）不进缓存，展示时按 seq 回查。
            if text.len() > MAX_CACHED_PAYLOAD_BYTES {
                return None;
            }
            match serde_json::from_str::<Value>(&text) {
                Ok(value) => Some(value),
                Err(error) => {
                    log::warn!(
                        "event 载荷 JSON 解析失败，跳过该 Part：session={session_id} seq={seq} error={error}"
                    );
                    None
                }
            }
        });

        let key = (message_id, part_id.clone());
        match patch_acc.get_mut(&key) {
            // 行按 seq 升序：后到的就是最大 seq，直接覆盖最终态。
            Some((patch, max_seq)) => {
                *max_seq = seq;
                patch.payload_seq = seq;
                patch.time_ms = time_ms;
                patch.payload = payload;
            }
            None => {
                patch_acc.insert(
                    key,
                    (
                        EventPatch {
                            part_type,
                            part_id,
                            min_seq: seq,
                            payload_seq: seq,
                            time_ms,
                            payload,
                        },
                        seq,
                    ),
                );
            }
        }
    }

    drop(rows);
    drop(stmt);

    // 没有 event 行 / 没有未删除消息也缓存一条空索引：详情页会逐条调用
    // detail，空结果不复用就会退化成 N 次索引范围查询。
    let mut messages: HashMap<String, MessageEventParts> = HashMap::new();
    for ((message_id, _part_id), seq) in content_first {
        messages
            .entry(message_id)
            .or_insert_with(|| MessageEventParts {
                content_first_seqs: Vec::new(),
                patches: Vec::new(),
            })
            .content_first_seqs
            .push(seq);
    }
    for ((message_id, _part_id), (patch, _max_seq)) in patch_acc {
        messages
            .entry(message_id)
            .or_insert_with(|| MessageEventParts {
                content_first_seqs: Vec::new(),
                patches: Vec::new(),
            })
            .patches
            .push(patch);
    }
    for message in messages.values_mut() {
        message.content_first_seqs.sort_unstable();
        message.patches.sort_by_key(|patch| patch.min_seq);
    }

    // 缓存字节预算按「真正进入缓存的 payload 序列化长度」计算一次，避免更新
    // 过程中反复序列化/扣减造成误差。
    let bytes = messages
        .values()
        .flat_map(|message| message.patches.iter())
        .filter_map(|patch| patch.payload.as_ref())
        .filter_map(|payload| serde_json::to_string(payload).ok())
        .map(|text| text.len())
        .sum();

    Ok(SessionIndex {
        db_path: None,
        expires_at: Instant::now(),
        rows: row_count,
        bytes,
        messages,
    })
}

fn known_messages(conn: &Connection, session_id: &str) -> Result<HashSet<String>, String> {
    let mut stmt = conn
        .prepare("SELECT id FROM main.session_message WHERE session_id = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([session_id], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut known = HashSet::new();
    for row in rows {
        known.insert(row.map_err(|e| e.to_string())?);
    }
    Ok(known)
}

/// 把 event 补丁合并进消息已映射好的 parts。
///
/// 返回 event **实际插入**的 step-finish 数量是否为 1：载荷被裁剪 / 回查失败
/// 时补丁会被跳过，调用方据此决定是否回退到合成 step-finish（P1 修复：
/// 「索引说有、apply 失败、结果两边都没有」）。
///
/// - `content_block_count`：`session_part` / 内联内容块数量（不含合成块）；
/// - `is_user_message`：用户消息的正文是 `data.text` 单块，event 的 text
///   分片数量与它没有一一对应关系，因此不做数量对齐，补丁统一追加到末尾；
/// - assistant 消息严格对齐：数量不一致就整体放弃，宁可不补也不猜位置。
pub(crate) fn apply(
    conn: &Connection,
    session_id: &str,
    message_id: &str,
    parts: &mut Vec<PartDTOOut>,
    content_block_count: usize,
    is_user_message: bool,
    event: &MessageEventParts,
) -> bool {
    if event.patches.is_empty() {
        return false;
    }
    if !is_user_message && event.content_first_seqs.len() != content_block_count {
        // 对齐校验失败：event 与 session_part / 内联块不一致时退回现状。
        return false;
    }

    let mut insertions: Vec<(usize, PartDTOOut)> = Vec::new();
    let mut inserted_step_finish = false;
    for patch in &event.patches {
        let payload = patch
            .payload
            .clone()
            .or_else(|| fetch_payload(conn, session_id, patch.payload_seq));
        let Some(payload) = payload else {
            continue;
        };

        let mut dto = part_shape::map_part_v2(
            PartMeta {
                id: &patch.part_id,
                message_id,
                session_id,
                data_size: serde_json::to_string(&payload)
                    .map(|text| text.len() as i64)
                    .unwrap_or(0),
            },
            &payload,
        );
        // event 顶层 `data.time` 是唯一可靠的展示时间；part 自带的 time 优先。
        if dto.time.is_none() {
            if let Some(time_ms) = patch.time_ms {
                dto.time = Some(PartTimeRange {
                    start: Some(time_ms),
                    end: None,
                });
            }
        }
        if dto.part_type == "step-finish" {
            inserted_step_finish = true;
        }

        let index = if is_user_message {
            parts.len()
        } else {
            event
                .content_first_seqs
                .partition_point(|seq| *seq < patch.min_seq)
        };
        insertions.push((index, dto));
    }

    if insertions.is_empty() {
        return false;
    }

    if is_user_message {
        // 用户消息：附件 / agent / compaction 追加在正文之后。
        parts.extend(insertions.into_iter().map(|(_, dto)| dto));
        return inserted_step_finish;
    }

    // assistant 消息：按位置插入。patches 已按 min_seq 升序，插入位置单调
    // 不减，因此一次顺序重建即可，不需要反复 `Vec::insert`。
    let mut merged = Vec::with_capacity(parts.len() + insertions.len());
    let mut cursor = 0usize;
    for (index, dto) in insertions {
        let index = index.min(parts.len());
        while cursor < index {
            merged.push(parts[cursor].clone());
            cursor += 1;
        }
        merged.push(dto);
    }
    while cursor < parts.len() {
        merged.push(parts[cursor].clone());
        cursor += 1;
    }
    *parts = merged;

    inserted_step_finish
}

/// 按 seq 回查单条最终载荷（只用于超过缓存上限的大载荷）。
///
/// 失败必须可观测：静默吞掉会让「附件为什么没显示」无从排查。日志只带
/// session / seq 与错误，不打印载荷正文（可能包含大段 base64）。
fn fetch_payload(conn: &Connection, session_id: &str, seq: i64) -> Option<Value> {
    let sql = format!(
        "SELECT json_extract(data, '$.part') FROM {EVENT_TABLE} \
         WHERE aggregate_id = ?1 AND type = ?2 AND seq = ?3"
    );
    let payload = conn
        .query_row(
            &sql,
            rusqlite::params![session_id, PART_EVENT_TYPE, seq],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional();

    match payload {
        Ok(Some(Some(text))) => match serde_json::from_str::<Value>(&text) {
            Ok(value) => Some(value),
            Err(error) => {
                log::warn!(
                    "event 载荷 JSON 解析失败，跳过该 Part：session={session_id} seq={seq} error={error}"
                );
                None
            }
        },
        Ok(Some(None)) | Ok(None) => {
            log::debug!(
                "event 载荷不存在（可能已被裁剪），跳过该 Part：session={session_id} seq={seq}"
            );
            None
        }
        Err(error) => {
            log::warn!(
                "event 载荷回查失败，跳过该 Part：session={session_id} seq={seq} error={error}"
            );
            None
        }
    }
}

/// 仅测试使用的构建探针：统计每个会话真实进入 `build_index` 的次数，
/// 并允许给指定会话注入构建延迟，让 single-flight 并发测试不依赖调度时序。
#[cfg(test)]
mod probe {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    #[derive(Default)]
    struct ProbeData {
        builds: HashMap<String, usize>,
        delays_ms: HashMap<String, u64>,
    }

    fn data() -> &'static Mutex<ProbeData> {
        static DATA: OnceLock<Mutex<ProbeData>> = OnceLock::new();
        DATA.get_or_init(|| Mutex::new(ProbeData::default()))
    }

    pub(super) fn before_build(session_id: &str) {
        let delay = {
            let mut data = data().lock().unwrap_or_else(|p| p.into_inner());
            *data.builds.entry(session_id.to_string()).or_insert(0) += 1;
            data.delays_ms.get(session_id).copied().unwrap_or(0)
        };
        if delay > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay));
        }
    }

    pub(super) fn builds(session_id: &str) -> usize {
        data()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .builds
            .get(session_id)
            .copied()
            .unwrap_or(0)
    }

    pub(super) fn set_delay(session_id: &str, delay_ms: u64) {
        data()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .delays_ms
            .insert(session_id.to_string(), delay_ms);
    }

    /// 只清指定会话的计数：探针是进程级共享的，全局清空会让并行测试
    /// 互相抹掉对方的计数（这正是旧版缓存测试不稳定的同类问题）。
    pub(super) fn reset(session_id: &str) {
        data()
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .builds
            .remove(session_id);
    }
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Barrier, Mutex};
    use std::time::Duration;

    use rusqlite::Connection;
    use serde_json::{json, Value};

    use super::{
        apply, has_event, invalidate_cache, probe, session_index, session_index_in, CacheState,
    };
    use crate::compat::test_support::{
        insert_event, insert_event_sequence, insert_v2_message, insert_v2_session, open_env,
        v2_events,
    };
    use crate::compat::parts::{map_message_with_blocks, map_message_with_blocks_opts, MapOptions};

    fn part_event(part: Value, time_ms: i64) -> String {
        json!({"part": part, "time": time_ms}).to_string()
    }

    /// 会话 id 唯一化：即使测试并行、缓存实例偶发共享，也不会互相命中。
    fn unique_id(prefix: &str) -> String {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        format!(
            "{prefix}_{}_{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        )
    }

    struct EventFixture {
        conn: Connection,
        session_id: String,
    }

    fn event_fixture() -> EventFixture {
        invalidate_cache();
        let conn = v2_events();
        let session_id = unique_id("ses_evt");
        insert_v2_session(&conn, &session_id, Some("事件会话"));
        insert_event_sequence(&conn, &session_id, 100);

        // assistant：reasoning -> text -> tool，并带两个步骤的 start/finish。
        insert_v2_message(
            &conn,
            "msg_a",
            &session_id,
            "assistant",
            1,
            100,
            &json!({
                "content": [
                    {"type": "reasoning", "text": "先想"},
                    {"type": "text", "text": "答案"},
                    {"type": "tool", "name": "read", "state": {"status": "completed"}}
                ],
                "finish": "stop",
                "tokens": {"input": 10, "output": 2}
            })
            .to_string(),
        );

        // 用户消息：正文在 data.text，event 里有附件与 agent。
        insert_v2_message(
            &conn,
            "msg_u",
            &session_id,
            "user",
            2,
            200,
            &json!({"text": "看下这个文件"}).to_string(),
        );

        // 已删除消息：event 有内容，但 session_message 没有 → 必须过滤。
        insert_v2_message(&conn, "msg_del", &session_id, "user", 3, 150, "{}");
        conn.execute("DELETE FROM session_message WHERE id = 'msg_del'", [])
            .expect("deleted message removes");

        let mut seq = 1;
        let mut push = |part: Value, time_ms: i64| {
            insert_event(
                &conn,
                &format!("evt_{seq}"),
                &session_id,
                seq,
                "message.part.updated.1",
                &part_event(part, time_ms),
            );
            seq += 1;
        };

        push(
            json!({"id": "prt_step_1", "messageID": "msg_a", "type": "step-start"}),
            100,
        );
        push(
            json!({"id": "prt_reason", "messageID": "msg_a", "type": "reasoning", "text": "先想"}),
            101,
        );
        push(
            json!({"id": "prt_text", "messageID": "msg_a", "type": "text", "text": "答案"}),
            102,
        );
        push(
            json!({"id": "prt_tool", "messageID": "msg_a", "type": "tool", "name": "read"}),
            103,
        );
        // step-finish 更新两次：最终态取最大 seq。
        push(
            json!({"id": "prt_finish_1", "messageID": "msg_a", "type": "step-finish",
                   "reason": "tool-calls", "tokens": {"input": 3, "output": 1}}),
            104,
        );
        push(
            json!({"id": "prt_finish_1", "messageID": "msg_a", "type": "step-finish",
                   "reason": "stop", "cost": 0.1,
                   "tokens": {"input": 10, "output": 2, "cache": {"read": 1, "write": 0}}}),
            105,
        );
        push(
            json!({"id": "prt_step_2", "messageID": "msg_a", "type": "step-start"}),
            106,
        );
        push(
            json!({"id": "prt_finish_2", "messageID": "msg_a", "type": "step-finish",
                   "reason": "stop", "tokens": {"input": 4, "output": 2}}),
            107,
        );

        // 用户消息：file / agent / compaction。
        push(
            json!({"id": "prt_file", "messageID": "msg_u", "type": "file",
                   "mime": "image/png", "filename": "a.png", "url": "data:image/png;base64,AA"}),
            201,
        );
        push(
            json!({"id": "prt_agent", "messageID": "msg_u", "type": "agent",
                   "name": "build", "source": {"value": "@build", "start": 0, "end": 6}}),
            202,
        );
        push(
            json!({"id": "prt_compaction", "messageID": "msg_u", "type": "compaction",
                   "auto": true}),
            203,
        );

        // 干扰事件：非目标类型 / 已删除消息。
        push(
            json!({"id": "prt_del", "messageID": "msg_del", "type": "step-start"}),
            300,
        );
        insert_event(
            &conn,
            "evt_other",
            &session_id,
            400,
            "message.updated.1",
            &json!({"info": {"id": "msg_a"}}).to_string(),
        );

        open_env(&conn);
        EventFixture { conn, session_id }
    }

    /// 文件型夹具：single-flight 并发测试需要多个连接指向同一个库。
    fn file_fixture(label: &str) -> (PathBuf, String) {
        let session_id = unique_id(label);
        let path = std::env::temp_dir().join(format!("opencode-w-{session_id}.db"));
        {
            let conn = Connection::open(&path).expect("file fixture opens");
            conn.execute_batch(crate::schema::fixtures::v2_schema())
                .expect("v2 schema applies");
            conn.execute_batch(crate::schema::fixtures::event_schema())
                .expect("event schema applies");
            insert_v2_session(&conn, &session_id, None);
            insert_v2_message(
                &conn,
                "msg_file",
                &session_id,
                "assistant",
                0,
                100,
                &json!({"content": [{"type": "text", "text": "正文"}]}).to_string(),
            );
            insert_event_sequence(&conn, &session_id, 10);
            insert_event(
                &conn,
                "evt_file_0",
                &session_id,
                0,
                "message.part.updated.1",
                &part_event(
                    json!({"id": "prt_file_text", "messageID": "msg_file", "type": "text", "text": "正文"}),
                    100,
                ),
            );
            insert_event(
                &conn,
                "evt_file_1",
                &session_id,
                1,
                "message.part.updated.1",
                &part_event(json!({"id": "prt_file_step", "messageID": "msg_file", "type": "step-start"}), 101),
            );
        }
        (path, session_id)
    }

    fn cleanup_file(path: &Path) {
        crate::db::remove_fixture_file(path);
        let wal = PathBuf::from(format!("{}-wal", path.display()));
        let shm = PathBuf::from(format!("{}-shm", path.display()));
        crate::db::remove_fixture_file_if_exists(&wal);
        crate::db::remove_fixture_file_if_exists(&shm);
    }

    #[test]
    fn capability_probe_reports_event_table() {
        let fixture = event_fixture();
        assert!(has_event(&fixture.conn));

        let plain = crate::compat::test_support::v2_fresh();
        assert!(!has_event(&plain));
    }

    #[test]
    fn assistant_patch_uses_min_seq_position_and_max_seq_payload() {
        let fixture = event_fixture();
        let index = session_index(&fixture.conn, &fixture.session_id).expect("event index loads");
        let event = index.message("msg_a").expect("msg_a has event parts");

        assert!(event.has_step_finish());
        // 3 个内容块（reasoning/text/tool）+ 4 个补丁（2 step-start + 2 step-finish）。
        assert_eq!(event.content_first_seqs, vec![2, 3, 4]);

        let blocks = json!([
            {"type": "reasoning", "text": "先想"},
            {"type": "text", "text": "答案"},
            {"type": "tool", "name": "read", "state": {"status": "completed"}}
        ])
        .as_array()
        .expect("array")
        .clone();
        // event 已提供 step-finish：不合成，只保留 event 的。
        let mut parts = map_message_with_blocks_opts(
            "msg_a",
            &fixture.session_id,
            "assistant",
            &json!({"content": blocks.clone(), "finish": "stop"}),
            &blocks,
            MapOptions {
                synthesize_step_finish: false,
            },
        );
        assert_eq!(parts.len(), 3);

        let inserted = apply(
            &fixture.conn,
            &fixture.session_id,
            "msg_a",
            &mut parts,
            3,
            false,
            event,
        );
        assert!(inserted, "event 实际插入了 step-finish");

        // step-start、step-finish、step-start、step-finish 分别插到对应内容块之间。
        let types: Vec<&str> = parts.iter().map(|part| part.part_type.as_str()).collect();
        assert_eq!(
            types,
            vec![
                "step-start",
                "reasoning",
                "text",
                "tool",
                "step-finish",
                "step-start",
                "step-finish"
            ]
        );

        // 最终态取最大 seq：reason=stop、cost=0.1、cache.read=1。
        let first_finish = &parts[4];
        assert_eq!(first_finish.reason.as_deref(), Some("stop"));
        assert_eq!(first_finish.cost, Some(0.1));
        assert_eq!(first_finish.tokens.as_ref().map(|t| t.cache_read), Some(1));
        assert_eq!(
            first_finish.time.as_ref().and_then(|time| time.start),
            Some(105),
            "展示时间来自 event 顶层 data.time"
        );
    }

    #[test]
    fn assistant_misalignment_abandons_patch_instead_of_guessing() {
        let fixture = event_fixture();
        let index = session_index(&fixture.conn, &fixture.session_id).expect("index");
        let event = index.message("msg_a").expect("parts");
        let blocks = json!([{"type": "text", "text": "只剩一块"}])
            .as_array()
            .unwrap()
            .clone();
        let mut parts = map_message_with_blocks(
            "msg_a",
            &fixture.session_id,
            "user",
            &json!({"content": blocks.clone()}),
            &blocks,
        );
        let before = parts.len();

        let inserted = apply(
            &fixture.conn,
            &fixture.session_id,
            "msg_a",
            &mut parts,
            1,
            false,
            event,
        );

        assert!(!inserted, "对齐失败时不得声称插入了 step-finish");
        assert_eq!(parts.len(), before, "数量不一致时整体放弃补丁");
        assert_eq!(parts[0].part_type, "text");
    }

    #[test]
    fn user_message_appends_file_agent_and_compaction() {
        let fixture = event_fixture();
        let index = session_index(&fixture.conn, &fixture.session_id).expect("index");
        let event = index.message("msg_u").expect("user parts");

        let blocks: Vec<Value> = Vec::new();
        let mut parts = map_message_with_blocks(
            "msg_u",
            &fixture.session_id,
            "user",
            &json!({"text": "看下这个文件"}),
            &blocks,
        );
        assert_eq!(parts.len(), 1);

        apply(
            &fixture.conn,
            &fixture.session_id,
            "msg_u",
            &mut parts,
            0,
            true,
            event,
        );

        let types: Vec<&str> = parts.iter().map(|part| part.part_type.as_str()).collect();
        assert_eq!(types, vec!["text", "file", "agent", "compaction"]);
        assert_eq!(parts[1].file_name.as_deref(), Some("a.png"));
        assert_eq!(parts[2].agent_name.as_deref(), Some("build"));
        assert_eq!(parts[3].compaction_auto, Some(true));
    }

    #[test]
    fn deleted_messages_are_filtered_out() {
        let fixture = event_fixture();
        let index = session_index(&fixture.conn, &fixture.session_id).expect("index");
        assert!(index.message("msg_del").is_none(), "已删除消息不得复活");
    }

    #[test]
    fn cache_reuse_avoids_second_scan_and_invalidate_clears_it() {
        let fixture = event_fixture();
        // 用注入缓存隔离：全局缓存的 TTL/失效不受其它并行测试影响。
        let state = CacheState::default();
        probe::reset(&fixture.session_id);
        let first = session_index_in(&fixture.conn, &fixture.session_id, &state)
            .expect("first load");
        let second = session_index_in(&fixture.conn, &fixture.session_id, &state)
            .expect("cached load");
        assert!(Arc::ptr_eq(&first, &second), "第二次命中缓存");
        assert_eq!(probe::builds(&fixture.session_id), 1, "只构建一次");

        invalidate_for(&state);
        let third = session_index_in(&fixture.conn, &fixture.session_id, &state)
            .expect("reload");
        assert!(!Arc::ptr_eq(&first, &third));
        assert_eq!(probe::builds(&fixture.session_id), 2, "失效后重建一次");
    }

    /// 清空注入缓存（与全局 `invalidate_cache` 同语义，但只作用于测试实例）。
    fn invalidate_for(state: &CacheState) {
        let mut cache = state
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        cache.entries.clear();
        cache.failures.clear();
        cache.total_rows = 0;
        cache.total_bytes = 0;
    }

    #[test]
    fn missing_event_table_is_a_noop() {
        invalidate_cache();
        let conn = crate::compat::test_support::v2_fresh();
        assert!(session_index(&conn, "ses_none").is_none());
    }

    #[test]
    fn concurrent_session_index_builds_only_once() {
        let (path, session_id) = file_fixture("ses_sf");
        probe::reset(&session_id);
        probe::set_delay(&session_id, 150);

        // 注入独立缓存实例：避免全局缓存被其他并行测试的 open_env 清空。
        let state = CacheState::default();
        let barrier = Arc::new(Barrier::new(8));
        let results: Mutex<Vec<bool>> = Mutex::new(Vec::new());

        std::thread::scope(|scope| {
            let mut handles = Vec::new();
            for _ in 0..8 {
                let path = path.clone();
                let session_id = session_id.clone();
                let barrier = Arc::clone(&barrier);
                let results = &results;
                let state = &state;
                handles.push(scope.spawn(move || {
                    let conn = Connection::open(&path).expect("thread connection opens");
                    barrier.wait();
                    let hit = session_index_in(&conn, &session_id, state)
                        .map(|index| index.message("msg_file").is_some())
                        .unwrap_or(false);
                    results.lock().unwrap_or_else(|p| p.into_inner()).push(hit);
                }));
            }
            for handle in handles {
                handle.join().expect("thread joins");
            }
        });

        assert!(
            results
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .iter()
                .all(|hit| *hit),
            "所有线程都必须拿到可用索引"
        );
        assert_eq!(
            probe::builds(&session_id),
            1,
            "同一会话并发只允许构建一次（single-flight）"
        );

        probe::set_delay(&session_id, 0);
        cleanup_file(&path);
    }

    #[test]
    fn ttl_expiry_rebuilds_exactly_once() {
        let fixture = event_fixture();
        probe::reset(&fixture.session_id);
        let state = CacheState {
            ttl: Duration::from_millis(20),
            ..CacheState::default()
        };

        assert!(session_index_in(&fixture.conn, &fixture.session_id, &state).is_some());
        assert_eq!(probe::builds(&fixture.session_id), 1);

        std::thread::sleep(Duration::from_millis(40));
        assert!(session_index_in(&fixture.conn, &fixture.session_id, &state).is_some());
        assert_eq!(probe::builds(&fixture.session_id), 2, "TTL 过期后重建");
    }

    #[test]
    fn session_capacity_eviction_rebuilds_the_oldest() {
        let conn = v2_events();
        let state = CacheState::default();
        let mut session_ids = Vec::new();
        for index in 0..17 {
            let session_id = unique_id(&format!("ses_cap{index}"));
            insert_v2_session(&conn, &session_id, None);
            insert_v2_message(
                &conn,
                &format!("{session_id}_msg"),
                &session_id,
                "assistant",
                0,
                100,
                &json!({"content": [{"type": "text", "text": "x"}]}).to_string(),
            );
            insert_event_sequence(&conn, &session_id, 10);
            insert_event(
                &conn,
                &format!("{session_id}_evt"),
                &session_id,
                0,
                "message.part.updated.1",
                &part_event(
                    json!({"id": format!("{session_id}_part"), "messageID": format!("{session_id}_msg"), "type": "step-start"}),
                    100,
                ),
            );
            session_ids.push(session_id);
        }
        open_env(&conn);
        probe::reset(&session_ids[0]);

        for session_id in &session_ids {
            assert!(session_index_in(&conn, session_id, &state).is_some());
        }
        // 容量 16：第 17 个会话写入时淘汰「最早过期」的第 0 个。
        assert_eq!(probe::builds(&session_ids[0]), 1);

        assert!(session_index_in(&conn, &session_ids[0], &state).is_some());
        assert_eq!(probe::builds(&session_ids[0]), 2, "被淘汰后需要重建");
    }

    #[test]
    fn incompatible_event_schema_is_negatively_cached() {
        let conn = crate::compat::test_support::v2_fresh();
        let session_id = unique_id("ses_bad_evt");
        insert_v2_session(&conn, &session_id, None);
        insert_v2_message(
            &conn,
            "msg_bad",
            &session_id,
            "assistant",
            0,
            100,
            &json!({"content": [{"type": "text", "text": "x"}]}).to_string(),
        );
        // 结构不兼容：event 表存在但缺少 seq / type / data 列。
        conn.execute_batch(
            "CREATE TABLE event (id TEXT PRIMARY KEY, aggregate_id TEXT NOT NULL);",
        )
        .expect("malformed event table creates");
        open_env(&conn);

        probe::reset(&session_id);
        let state = CacheState::default();
        assert!(session_index_in(&conn, &session_id, &state).is_none());
        assert!(session_index_in(&conn, &session_id, &state).is_none());
        assert_eq!(
            probe::builds(&session_id),
            1,
            "结构不兼容时只尝试一次，短 TTL 内不再重试"
        );
    }

    #[test]
    fn oversized_payload_is_fetched_lazily_and_failure_is_not_silent() {
        let conn = v2_events();
        let session_id = unique_id("ses_lazy");
        insert_v2_session(&conn, &session_id, None);
        insert_v2_message(
            &conn,
            "msg_lazy",
            &session_id,
            "user",
            0,
            100,
            &json!({"text": "附件"}).to_string(),
        );
        insert_event_sequence(&conn, &session_id, 10);
        let huge_url = format!("data:image/png;base64,{}", "A".repeat(70_000));
        insert_event(
            &conn,
            "evt_lazy",
            &session_id,
            0,
            "message.part.updated.1",
            &part_event(
                json!({"id": "prt_lazy", "messageID": "msg_lazy", "type": "file",
                       "mime": "image/png", "filename": "big.png", "url": huge_url}),
                100,
            ),
        );
        open_env(&conn);

        let index = session_index(&conn, &session_id).expect("index");
        let event = index.message("msg_lazy").expect("event parts");

        // 1) 缓存里没有大载荷：apply 会按 seq 回查到完整 URL。
        let mut parts = map_message_with_blocks(
            "msg_lazy",
            &session_id,
            "user",
            &json!({"text": "附件"}),
            &[],
        );
        apply(&conn, &session_id, "msg_lazy", &mut parts, 0, true, event);
        let file = parts
            .iter()
            .find(|part| part.part_type == "file")
            .expect("file part is patched from event");
        assert_eq!(
            file.file_url.as_deref().map(str::len),
            Some(huge_url.len()),
            "惰性回查必须拿回完整 URL"
        );

        // 2) 行被裁剪后回查失败：apply 跳过该 Part，且不 panic。
        conn.execute("DELETE FROM event WHERE id = 'evt_lazy'", [])
            .expect("event row removes");
        let mut parts = map_message_with_blocks(
            "msg_lazy",
            &session_id,
            "user",
            &json!({"text": "附件"}),
            &[],
        );
        apply(&conn, &session_id, "msg_lazy", &mut parts, 0, true, event);
        assert!(
            parts.iter().all(|part| part.part_type != "file"),
            "载荷缺失时跳过，不影响正文"
        );
    }

    #[test]
    fn failed_payload_fetch_reports_no_step_finish_so_caller_can_fallback() {
        // 构造一个「索引声明有 step-finish、但载荷已不可回查」的索引：
        // apply 必须返回 false，调用方据此补回合成 step-finish。
        let conn = v2_events();
        let session_id = unique_id("ses_missing_payload");
        insert_v2_session(&conn, &session_id, None);
        insert_v2_message(
            &conn,
            "msg_missing",
            &session_id,
            "assistant",
            0,
            100,
            &json!({"content": []}).to_string(),
        );
        insert_event_sequence(&conn, &session_id, 10);
        open_env(&conn);

        let index = session_index(&conn, &session_id).expect("empty index");
        // 手工注入一个 payload 不可回查的补丁（seq 999 不存在）。
        let event = super::MessageEventParts {
            content_first_seqs: Vec::new(),
            patches: vec![super::EventPatch {
                part_type: String::from("step-finish"),
                part_id: String::from("prt_missing"),
                min_seq: 0,
                payload_seq: 999,
                time_ms: Some(100),
                payload: None,
            }],
        };
        assert!(index.message("msg_missing").is_none(), "索引本身无该消息");

        let mut parts = map_message_with_blocks(
            "msg_missing",
            &session_id,
            "assistant",
            &json!({"content": []}),
            &[],
        );
        parts.clear();
        let inserted = apply(
            &conn,
            &session_id,
            "msg_missing",
            &mut parts,
            0,
            false,
            &event,
        );
        assert!(!inserted);
        assert!(parts.is_empty());
    }
}
