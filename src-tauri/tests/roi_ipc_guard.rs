//! 守卫：ROI IPC 通道与 Rust 命令注册名必须一致。
//!
//! 背景：`src/lib/ipc.ts` 将 channel 按 `:`→`_`、camelCase→snake_case 规则映射为
//! Tauri command 名。`shared/ipc-channels.ts` 的 `ROI_SNAPSHOT: 'roi:snapshot'`
//! 必须对应 `main.rs` 里注册的 `commands::roi_snapshot`，否则前端 invoke 会静默失败。

use std::path::PathBuf;

fn manifest_dir() -> PathBuf {
    std::env::var_os("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn read(path: &std::path::Path) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("读取 {} 失败: {e}", path.display()))
}

#[test]
fn roi_channels_are_declared_and_commands_registered() {
    let root = manifest_dir()
        .parent()
        .expect("src-tauri should have parent")
        .to_path_buf();
    let ipc_channels_ts = read(&root.join("shared/ipc-channels.ts"));
    let main_rs = read(&manifest_dir().join("src/main.rs"));

    // 与 `src/lib/ipc.ts` 的 channel → command 转换逐字一致：
    // 冒号/连字符 → 下划线，驼峰边界插入下划线，最后小写。
    fn command_name(channel: &str) -> String {
        let mut out = String::new();
        let chars: Vec<char> = channel.chars().collect();
        for (index, ch) in chars.iter().enumerate() {
            match ch {
                ':' | '-' => out.push('_'),
                c if c.is_ascii_uppercase() => {
                    if index > 0 && chars[index - 1].is_ascii_lowercase() {
                        out.push('_');
                    }
                    out.push(c.to_ascii_lowercase());
                }
                c => out.push(*c),
            }
        }
        out.to_ascii_lowercase()
    }

    for (constant, channel) in [
        ("ROI_SNAPSHOT", "roi:snapshot"),
        ("ROI_SESSIONS", "roi:sessions"),
        ("ROI_DOCTOR", "roi:doctor"),
    ] {
        let declaration = format!("{constant}: '{channel}'");
        assert!(
            ipc_channels_ts.contains(&declaration),
            "shared/ipc-channels.ts 缺少 {declaration}"
        );
        let command = format!("commands::{}", command_name(channel));
        assert!(
            main_rs.contains(&command),
            "src-tauri/src/main.rs 未注册 {command}（channel={channel}）"
        );
        // 命令函数本身也必须存在，防止只改注册名不改函数。
        let function = format!("pub async fn {}(", command_name(channel));
        let commands_rs = read(&manifest_dir().join("src/commands/roi.rs"));
        assert!(
            commands_rs.contains(&function),
            "src-tauri/src/commands/roi.rs 缺少 {function}"
        );
    }
}
