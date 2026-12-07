//! 12 种 Part 测试共享层：合成夹具 + DDL。
//!
//! 只被 `src-tauri/tests/` 下的集成测试引用；不进入生产二进制。

#![allow(dead_code)]

pub mod fixtures;
pub mod schema;
