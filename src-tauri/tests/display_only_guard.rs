//! 架构守卫：`event` 只能是 display-only（只读展示/归因，不得删除或写入）。
//!
//! ADR 0014 / 设计 §3.2 约束：`stats_v2`、`search`、`todos`、`fork_stats`、
//! `messages_list` 预览都不得读取 `event`。
//! v1.6 存储归因（`compat/storage.rs`）与清理预览的归档字节展示
//! （`commands/cleanup.rs`）允许只读 `event`，但不得删除/清理 event 行。
//!
//! 这是源码级检查（而非运行期），因为 crate 是 bin-only，集成测试拿不到
//! 生产函数的可见性。允许读取 `event` 的文件被显式列出；新增消费方必须先改
//! ADR，再加白名单。

use std::path::{Path, PathBuf};

/// 允许出现 `FROM event` / `JOIN event` / `main.event` 的文件（相对 `src/`）。
const EVENT_READ_ALLOWLIST: &[&str] = &[
    "compat/event_parts.rs",
    "compat/messages.rs",
    "compat/storage.rs",
    "commands/cleanup.rs",
];

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = std::fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("读取目录 {} 失败：{e}", dir.display()));
    for entry in entries {
        let entry = entry.expect("目录项");
        let path = entry.path();
        if path.is_dir() {
            collect_rs_files(&path, out);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

/// 真实 SQL 读取 `event` 的形态（排除注释里的“不读 event”）。
fn reads_event_table(source: &str) -> bool {
    ["FROM event", "JOIN event", "main.event", "FROM main.event"]
        .iter()
        .any(|needle| source.contains(needle))
}

fn manifest_dir() -> PathBuf {
    std::env::var_os("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

#[test]
fn only_display_paths_may_read_the_event_table() {
    let src = manifest_dir().join("src");
    let mut files = Vec::new();
    collect_rs_files(&src, &mut files);
    assert!(!files.is_empty(), "必须能在 {} 找到源码", src.display());

    let mut violations = Vec::new();
    for file in &files {
        let relative = file
            .strip_prefix(&src)
            .expect("相对路径")
            .to_string_lossy()
            .replace('\\', "/");

        if EVENT_READ_ALLOWLIST.contains(&relative.as_str()) {
            continue;
        }

        let source = std::fs::read_to_string(file)
            .unwrap_or_else(|e| panic!("读取 {} 失败：{e}", file.display()));
        if reads_event_table(&source) {
            violations.push(relative);
        }
    }

    assert!(
        violations.is_empty(),
        "以下文件读取了 event，但不在 display-only 白名单 {EVENT_READ_ALLOWLIST:?} 中：{violations:#?}"
    );
}

#[test]
fn event_parts_module_is_not_reused_by_stats_or_search_paths() {
    let src = manifest_dir().join("src");
    let mut files = Vec::new();
    collect_rs_files(&src, &mut files);

    let mut violations = Vec::new();
    for file in &files {
        let relative = file
            .strip_prefix(&src)
            .expect("相对路径")
            .to_string_lossy()
            .replace('\\', "/");

        if relative == "compat/event_parts.rs" {
            continue;
        }

        let source = std::fs::read_to_string(file)
            .unwrap_or_else(|e| panic!("读取 {} 失败：{e}", file.display()));
        let illegal = source.lines().any(|line| {
            line.contains("event_parts::") && !line.contains("invalidate_cache")
        });
        if illegal && relative != "compat/messages.rs" && relative != "compat/mod.rs" {
            violations.push(relative);
        }
    }

    // 后端尚未落地 event_parts.rs 时，本测试天然通过（没有消费方）。
    assert!(
        violations.is_empty(),
        "event_parts 只能被 messages::detail 消费，违规文件：{violations:#?}"
    );
}
