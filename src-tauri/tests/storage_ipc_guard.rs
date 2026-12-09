//! 守卫：storage IPC 通道名经前端映射后，必须与 Rust 命令注册名一致。
//!
//! 背景：`src/lib/ipc.ts` 将 channel 按 `:`→`_`、camelCase→snake_case、`-`→`_`、lowercase
//! 规则映射为 Tauri command 名；若 `shared/ipc-channels.ts` 的值与 Rust 命令不对齐，
//! 前端会 invoke 一个不存在的命令（如 storage_projects -> storage_projects，但 Rust 只有
//! storage_by_project），导致页面静默失败。

use std::path::PathBuf;

fn manifest_dir() -> PathBuf {
    std::env::var_os("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 复刻 `src/lib/ipc.ts` 的 channel -> command 映射规则。
fn channel_to_command(channel: &str) -> String {
    // 1) ':' -> '_'
    let mut s = channel.replace(':', "_");
    // 2) camelCase boundary: lowercase/digit followed by uppercase -> insert '_'
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(chars.len() + 8);
    for i in 0..chars.len() {
        let c = chars[i];
        if i > 0 {
            let prev = chars[i - 1];
            if (prev.is_ascii_lowercase() || prev.is_ascii_digit()) && c.is_ascii_uppercase() {
                out.push('_');
            }
        }
        out.push(c);
    }
    s = out;
    // 3) '-' -> '_'
    s = s.replace('-', "_");
    // 4) lowercase
    s.to_lowercase()
}

/// 从 `shared/ipc-channels.ts` 中提取所有 `STORAGE_*: '...'` 的通道值。
fn extract_storage_channels(ipc_channels_ts: &str) -> Vec<(String, String)> {
    let mut result = Vec::new();
    for line in ipc_channels_ts.lines() {
        let trimmed = line.trim();
        // Match lines like: STORAGE_OVERVIEW: 'storage:overview',
        if !trimmed.starts_with("STORAGE_") {
            continue;
        }
        // Extract constant name (before ':')
        let Some(colon_idx) = trimmed.find(':') else {
            continue;
        };
        let const_name = trimmed[..colon_idx].trim().to_string();
        // Extract quoted value (single or double quotes)
        let rest = &trimmed[colon_idx + 1..];
        let value = extract_quoted(rest).unwrap_or_else(|| {
            panic!("无法从行中提取 STORAGE_* 通道值: {trimmed}")
        });
        result.push((const_name, value));
    }
    result
}

fn extract_quoted(s: &str) -> Option<String> {
    let s = s.trim();
    let (quote, start) = if let Some(i) = s.find('\'') {
        ('\'', i)
    } else {
        let i = s.find('"')?;
        ('"', i)
    };
    let rest = &s[start + 1..];
    let end = rest.find(quote)?;
    Some(rest[..end].to_string())
}

#[test]
fn storage_channels_map_to_registered_rust_commands() {
    let root = manifest_dir().parent().expect("src-tauri should have parent").to_path_buf();
    let ipc_channels_path = root.join("shared/ipc-channels.ts");
    let main_rs_path = manifest_dir().join("src/main.rs");

    let ipc_channels_ts = std::fs::read_to_string(&ipc_channels_path)
        .unwrap_or_else(|e| panic!("读取 {} 失败: {e}", ipc_channels_path.display()));
    let main_rs = std::fs::read_to_string(&main_rs_path)
        .unwrap_or_else(|e| panic!("读取 {} 失败: {e}", main_rs_path.display()));

    let storage_channels = extract_storage_channels(&ipc_channels_ts);
    assert!(
        !storage_channels.is_empty(),
        "未在 {} 中找到任何 STORAGE_* 通道常量",
        ipc_channels_path.display()
    );

    let mut missing: Vec<String> = Vec::new();
    for (const_name, channel) in &storage_channels {
        let command = channel_to_command(channel);
        let needle = format!("commands::{command}");
        if !main_rs.contains(&needle) {
            missing.push(format!(
                "- {const_name} ('{channel}') -> 映射命令 '{command}'，但 src-tauri/src/main.rs 中未找到 '{needle}' 注册"
            ));
        }
    }

    assert!(
        missing.is_empty(),
        "以下 storage 通道映射到的 Rust 命令未在 main.rs 注册（请对齐 shared/ipc-channels.ts 与 src-tauri/src/commands/storage.rs 的命名）:\n{}",
        missing.join("\n")
    );
}

#[test]
fn channel_to_command_matches_frontend_rules() {
    // Sanity checks mirroring src/lib/ipc.ts mapping
    assert_eq!(channel_to_command("storage:overview"), "storage_overview");
    assert_eq!(channel_to_command("storage:by-project"), "storage_by_project");
    assert_eq!(channel_to_command("storage:by-session"), "storage_by_session");
    assert_eq!(channel_to_command("storage:by-part-type"), "storage_by_part_type");
    assert_eq!(channel_to_command("dashboard:toolRanking"), "dashboard_tool_ranking");
    assert_eq!(channel_to_command("messages:list-by-parent"), "messages_list_by_parent");
}
