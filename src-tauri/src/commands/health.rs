use tauri::{AppHandle, Manager};
use std::time::Instant;

use crate::compat::compat_report::{self, CompatReport};
use crate::db::{self, DbState};
use crate::models::dto::IpcResult;
use crate::schema::{self, SchemaMode};

/// database:health — returns lightweight database status for UI refreshes.
#[tauri::command]
pub async fn database_health(app: AppHandle) -> IpcResult<db::HealthInfo> {
    let db = app.state::<DbState>().clone_inner();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let info = db::lightweight_health_check(&db);
        #[cfg(debug_assertions)]
        eprintln!(
            "[perf] database_health_lightweight: {}ms",
            started.elapsed().as_millis()
        );
        // Return the health info even on failure — frontend reads .error field
        IpcResult::ok(info)
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {}", e)))
}

/// database:compatReport — 上游 DB 兼容巡检（1.5.0 T2-1）。
///
/// 只读检查读取假设是否仍成立（session_part / 内容源 / 块形状），< 100ms。
/// 探测失败只返回 Info 警告，不阻塞主流程（11 设计 §6）。
#[tauri::command]
pub async fn database_compat_report(app: AppHandle) -> IpcResult<CompatReport> {
    let state = app.state::<DbState>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mode = state
            .schema()
            .map(|info| info.mode)
            .or_else(|| {
                let pool = state.clone_inner();
                db::get_db(&pool)
                    .ok()
                    .and_then(|conn| schema::detect_mode(&conn).ok())
            })
            .unwrap_or(SchemaMode::Unsupported);
        let pool = state.clone_inner();
        let conn = match db::get_db(&pool) {
            Ok(conn) => conn,
            Err(e) => return IpcResult::err(e),
        };
        IpcResult::ok(compat_report::inspect(&conn, mode))
    })
    .await
    .unwrap_or_else(|e| IpcResult::err(format!("thread error: {}", e)))
}

/// database:integrityCheck — runs SQLite's full integrity diagnostic on demand.
#[tauri::command]
pub async fn database_integrity_check(app: AppHandle) -> IpcResult<db::IntegrityCheckResult> {
    let db = app.state::<DbState>().clone_inner();
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let result = db::integrity_check(&db);
        #[cfg(debug_assertions)]
        eprintln!(
            "[perf] database_integrity_check: {}ms",
            started.elapsed().as_millis()
        );
        IpcResult::ok(result)
    })
        .await
        .unwrap_or_else(|e| IpcResult::err(format!("thread error: {}", e)))
}
