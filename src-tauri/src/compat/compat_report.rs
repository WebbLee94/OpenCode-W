//! 上游 DB 兼容巡检（smoke check，1.5.0 T2-1）。
//!
//! 目标不是自动修复，而是尽早发现上游 OpenCode 存储形态变化，把「应用读不到」
//! 与「数据本来就没有」区分开（ADR 0012：只读、不写库、不做自动纠错）。
//!
//! 设计见 11-上游DB兼容巡检-smoke-check设计.md：
//! - 打开/切换数据源时只读检查，预算 < 100ms；
//! - 断言「读取所需的能力」，不硬编码表清单（上游频繁新增迁移表）；
//! - 检查项 C1–C8，只查 sqlite_master / PRAGMA / 近 7 天 LIMIT 采样；
//! - 结构化日志不含用户正文 / 路径敏感信息。

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use crate::schema::SchemaMode;

/// 当前本地时间戳（毫秒）。
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 内容源判定。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ContentSource {
    /// 旧 v2 库：正文在内联 content[]。
    Inline,
    /// 新格式：正文在 session_part。
    SessionPart,
    /// 混合：两种形态都有（同一库内不同消息）。
    Mixed,
    /// 无法判定（v1 库、探测失败）。
    Unknown,
}

/// 警告级别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    Info,
    Warn,
    High,
}

/// 单条兼容性警告。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatWarning {
    /// 稳定错误码，便于用户反馈。
    pub code: &'static str,
    pub severity: Severity,
    /// 用户可读原因。
    pub message: String,
    /// 可执行建议。
    pub hint: Option<String>,
}

/// 巡检结果（跨 IPC 暴露为 CompatReportDTO）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatReport {
    pub mode: SchemaMode,
    pub has_session_part: bool,
    pub content_source: ContentSource,
    pub warnings: Vec<CompatWarning>,
    /// 探测耗时（毫秒），用于确认 < 100ms 预算。
    pub elapsed_ms: u128,
    /// 探测时的本地时间戳（毫秒）。
    pub checked_at: i64,
}

/// 稳定错误码（11 设计 §4）。
const CODE_MISSING_CONTENT_EMPTY: &str = "COMPAT_SESSION_PART_MISSING_CONTENT_EMPTY";
const CODE_SHAPE_CHANGED: &str = "COMPAT_SESSION_PART_SHAPE_CHANGED";
const CODE_COLUMNS_MISSING: &str = "COMPAT_SESSION_PART_COLUMNS_MISSING";
const CODE_LEGACY_FROZEN: &str = "COMPAT_LEGACY_TABLES_FROZEN";

/// 巡检所需的最小列集合（C8）。
const REQUIRED_PART_COLUMNS: [&str; 3] = ["message_id", "ordinal", "data"];

/// 执行一次只读巡检。
///
/// 探测失败不抛错：记录一条 Info 警告并返回 Unknown，绝不阻塞主流程。
pub fn inspect(conn: &Connection, mode: SchemaMode) -> CompatReport {
    let started = std::time::Instant::now();
    let mut warnings = Vec::new();
    let checked_at = now_ms();

    let has_part = super::content::has_session_part(conn);

    // v1 库：走 v1 分支，不误报。
    if !mode.is_v2() {
        warnings.push(CompatWarning {
            code: CODE_LEGACY_FROZEN,
            severity: Severity::Info,
            message: String::from("当前为 v1 数据库，使用旧表读取"),
            hint: None,
        });
        return CompatReport {
            mode,
            has_session_part: has_part,
            content_source: ContentSource::Unknown,
            warnings,
            elapsed_ms: started.elapsed().as_millis(),
            checked_at,
        };
    }

    // C8：session_part 列是否齐全（读路径只依赖 message_id/ordinal/data）。
    let mut columns_ok = true;
    if has_part {
        let columns = part_columns(conn);
        columns_ok = REQUIRED_PART_COLUMNS.iter().all(|c| columns.contains(&c.to_string()));
        if !columns_ok {
            warnings.push(CompatWarning {
                code: CODE_COLUMNS_MISSING,
                severity: Severity::High,
                message: String::from("session_part 缺少读取必需的列（message_id/ordinal/data）"),
                hint: Some(String::from("请升级 OpenCode-W，或反馈当前 OpenCode 版本")),
            });
        }
    }

    // C3/C4：近 7 天采样（窗口固定，与仪表盘默认窗口解耦）。
    let since = checked_at - 7 * 24 * 60 * 60 * 1000;
    let inline_empty = sample_inline_empty(conn, since); // C3
    let part_rows = count_recent_part_rows(conn, since); // C4

    // C5：content=[] 且 part 无行 → 高危。
    if inline_empty && part_rows == 0 {
        warnings.push(CompatWarning {
            code: CODE_MISSING_CONTENT_EMPTY,
            severity: Severity::High,
            message: String::from("近期会话正文既不在内联 content，也不在 session_part"),
            hint: Some(String::from("可能上游正在迁移，请稍后重试或反馈 OpenCode 版本")),
        });
    }

    // C6：采样块形状，检查 type 是否为已知值。
    let shape_changed = if has_part && columns_ok {
        sample_shape_changed(conn)
    } else {
        false
    };
    if shape_changed {
        warnings.push(CompatWarning {
            code: CODE_SHAPE_CHANGED,
            severity: Severity::Warn,
            message: String::from("session_part 的内容块形状与预期不同，部分内容可能无法显示"),
            hint: Some(String::from("请升级 OpenCode-W 或反馈当前 OpenCode 版本")),
        });
    }

    // C7：旧表存在仅记录（信息级）。
    if has_legacy_tables(conn) {
        warnings.push(CompatWarning {
            code: CODE_LEGACY_FROZEN,
            severity: Severity::Info,
            message: String::from("库中存在旧表冻结副本，不参与 v2 读取"),
            hint: None,
        });
    }

    // 内容源判定（审查 P2-5）：以「表存在 + 全库是否存在 part 行」为基准，
    // 7 天采样只用于区分 SessionPart / Mixed。用户 >7 天不活跃时近期采样
    // 全为 0，原判定会误报 Inline——实际内容源早已切换到 session_part。
    let any_part_rows = has_part
        && conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM main.session_part LIMIT 1)",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap_or(0)
            != 0;
    let content_source = if !has_part || !any_part_rows {
        ContentSource::Inline
    } else if inline_empty {
        ContentSource::SessionPart
    } else {
        ContentSource::Mixed
    };

    let elapsed_ms = started.elapsed().as_millis();
    if elapsed_ms >= 100 {
        log::warn!(
            "[compat] mode={:?} content_source={:?} elapsed={}ms 超出 100ms 预算",
            mode,
            content_source,
            elapsed_ms
        );
    }

    CompatReport {
        mode,
        has_session_part: has_part,
        content_source,
        warnings,
        elapsed_ms,
        checked_at,
    }
}

/// C8：读取 session_part 的列名。
fn part_columns(conn: &Connection) -> Vec<String> {
    let mut stmt = match conn.prepare("PRAGMA main.table_info(session_part)") {
        Ok(stmt) => stmt,
        Err(_) => return Vec::new(),
    };
    let rows = stmt.query_map([], |row| row.get::<_, String>(1));
    match rows {
        Ok(rows) => rows.filter_map(Result::ok).collect(),
        Err(_) => Vec::new(),
    }
}

/// C3：近 7 天内是否存在 `content=[]` 的 assistant 消息（LIMIT 1 采样）。
fn sample_inline_empty(conn: &Connection, since: i64) -> bool {
    conn.query_row(
        "SELECT 1 FROM main.session_message \
         WHERE type = 'assistant' AND time_created >= ?1 \
           AND json_array_length(data, '$.content') = 0 LIMIT 1",
        [since],
        |_| Ok(true),
    )
    .optional()
    .ok()
    .flatten()
    .unwrap_or(false)
}

/// C4：近 7 天 session_part 行数（走主键 JOIN + time_created 索引）。
fn count_recent_part_rows(conn: &Connection, since: i64) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM main.session_part sp \
         JOIN main.session_message sm ON sm.id = sp.message_id \
         WHERE sm.time_created >= ?1",
        [since],
        |row| row.get::<_, i64>(0),
    )
    .unwrap_or(0)
}

/// C6：采样 1–5 条 part 的 type，出现未知 type 视为形状变化。
fn sample_shape_changed(conn: &Connection) -> bool {
    let known = ["tool", "text", "reasoning"];
    let mut stmt = match conn.prepare(
        "SELECT DISTINCT type FROM main.session_part LIMIT 5",
    ) {
        Ok(stmt) => stmt,
        Err(_) => return false,
    };
    let rows = stmt.query_map([], |row| row.get::<_, String>(0));
    match rows {
        Ok(rows) => rows.filter_map(Result::ok).any(|t| !known.contains(&t.as_str())),
        Err(_) => false,
    }
}

/// C7：是否存在旧表（只读探测）。
fn has_legacy_tables(conn: &Connection) -> bool {
    super::table_exists(conn, "message").unwrap_or(false)
        || super::table_exists(conn, "part").unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{inspect, now_ms, ContentSource, Severity};
    use crate::compat::test_support::{
        insert_session_part, insert_v2_session, open_env, v2_fresh, v2_mixed, v2_parts,
    };
    use crate::schema::SchemaMode;

    /// 构造「新格式」库：assistant content=[]，正文在 session_part（近 7 天）。
    fn new_format_db() -> rusqlite::Connection {
        let conn = v2_parts();
        insert_v2_session(&conn, "ses", None);
        let now = now_ms();
        conn.execute(
            "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
             VALUES ('m','ses','assistant',0,?1,?1,'{\"content\":[]}')",
            rusqlite::params![now],
        )
        .expect("message inserts");
        insert_session_part(
            &conn,
            "m",
            "ses",
            0,
            "text",
            &json!({"type":"text","text":"正文"}).to_string(),
        );
        open_env(&conn);
        conn
    }

    #[test]
    fn old_v2_library_reports_inline_without_warnings() {
        let conn = v2_fresh();
        insert_v2_session(&conn, "ses", None);
        let now = now_ms();
        conn.execute(
            "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
             VALUES ('m','ses','assistant',0,?1,?1,'{\"content\":[{\"type\":\"text\",\"text\":\"正文\"}]}')",
            rusqlite::params![now],
        )
        .expect("message inserts");
        open_env(&conn);

        let report = inspect(&conn, SchemaMode::V2Fresh);
        assert_eq!(report.content_source, ContentSource::Inline);
        assert!(!report.has_session_part);
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);
    }

    #[test]
    fn new_format_library_reports_session_part_without_high_warnings() {
        let conn = new_format_db();
        let report = inspect(&conn, SchemaMode::V2Fresh);
        assert_eq!(report.content_source, ContentSource::SessionPart);
        assert!(report.has_session_part);
        assert!(
            !report
                .warnings
                .iter()
                .any(|w| w.severity == Severity::High),
            "{:?}",
            report.warnings
        );
    }

    /// P2-5 回归：part 行在 7 天采样窗口之外（用户长期不活跃）时，全库仍有
    /// part 行 → content_source 不得误判为 Inline（修复前误报 Inline）。
    /// 近 7 天两源都采不到样本，保守报告 Mixed / SessionPart 均可，Inline 不行。
    #[test]
    fn inactive_user_with_old_part_rows_never_reports_inline() {
        let conn = new_format_db();
        let eight_days_ago = now_ms() - 8 * 24 * 60 * 60 * 1000;
        conn.execute(
            "UPDATE session_message SET time_created = ?1, time_updated = ?1",
            rusqlite::params![eight_days_ago],
        )
        .expect("message time shift");
        conn.execute(
            "UPDATE session_part SET time_created = ?1, time_updated = ?1",
            rusqlite::params![eight_days_ago],
        )
        .expect("part time shift");

        let report = inspect(&conn, SchemaMode::V2Fresh);
        assert_ne!(report.content_source, ContentSource::Inline);
        assert!(matches!(
            report.content_source,
            ContentSource::SessionPart | ContentSource::Mixed
        ));
    }

    /// C5 高危：有 session_part 表，但近窗 content=[] 且 part 无行。
    #[test]
    fn cleared_session_part_raises_high_warning() {
        let conn = v2_parts();
        insert_v2_session(&conn, "ses", None);
        let now = now_ms();
        conn.execute(
            "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
             VALUES ('m','ses','assistant',0,?1,?1,'{\"content\":[]}')",
            rusqlite::params![now],
        )
        .expect("message inserts");
        open_env(&conn);

        let report = inspect(&conn, SchemaMode::V2Fresh);
        assert!(
            report
                .warnings
                .iter()
                .any(|w| w.code == super::CODE_MISSING_CONTENT_EMPTY && w.severity == Severity::High)
        );
    }

    /// C8 高危：session_part 缺必需列。
    #[test]
    fn missing_columns_raises_high_warning() {
        let conn = v2_fresh();
        conn.execute_batch(
            "CREATE TABLE session_part (message_id TEXT, session_id TEXT, type TEXT, data TEXT);",
        )
        .expect("bad session_part table");
        open_env(&conn);

        let report = inspect(&conn, SchemaMode::V2Fresh);
        assert!(
            report
                .warnings
                .iter()
                .any(|w| w.code == super::CODE_COLUMNS_MISSING && w.severity == Severity::High)
        );
    }

    /// C6 警告：未知块 type。
    #[test]
    fn unknown_block_shape_raises_warning() {
        let conn = new_format_db();
        conn.execute(
            "INSERT INTO session_part (message_id, session_id, ordinal, type, time_created, time_updated, data)
             VALUES ('m','ses',1,'future-block',?1,?1,'{}')",
            rusqlite::params![now_ms()],
        )
        .expect("future part inserts");

        let report = inspect(&conn, SchemaMode::V2Fresh);
        assert!(
            report
                .warnings
                .iter()
                .any(|w| w.code == super::CODE_SHAPE_CHANGED && w.severity == Severity::Warn)
        );
    }

    #[test]
    fn v1_library_uses_v1_branch_without_false_alarms() {
        let conn = v2_mixed();
        conn.execute_batch("DROP TABLE session_message; DROP TABLE session_v2;")
            .expect("v2 tables drop");
        open_env(&conn);

        let report = inspect(&conn, SchemaMode::V1);
        assert_eq!(report.content_source, ContentSource::Unknown);
        assert!(
            !report
                .warnings
                .iter()
                .any(|w| w.severity == Severity::High)
        );
    }
}
