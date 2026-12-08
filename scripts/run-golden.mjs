#!/usr/bin/env node
/**
 * 真库 golden 运行器。
 *
 * 用法：
 *   node scripts/run-golden.mjs --check   # 只校验 OPENCODE_W_TEST_DB
 *   node scripts/run-golden.mjs           # 运行 projection_golden_real_db（--ignored）
 *
 * --check：存在且文件可读 → 打印 `OK <path>` 退出 0；否则打印错误退出 1。
 * 不带 --check：在 src-tauri 下运行 cargo test，透传退出码。
 */
import { accessSync, constants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const dbPath = process.env.OPENCODE_W_TEST_DB;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (checkOnly) {
  if (!dbPath) {
    fail('ERROR: 需要 OPENCODE_W_TEST_DB 指向真实 opencode.db');
  }
  try {
    accessSync(dbPath, constants.R_OK);
  } catch {
    fail(`ERROR: 需要 OPENCODE_W_TEST_DB 指向真实 opencode.db（当前路径不可读: ${dbPath}）`);
  }
  console.log(`OK ${dbPath}`);
  process.exit(0);
}

// 运行前也做一次基本校验，给出明确错误（与 --check 一致）。
if (!dbPath) {
  fail('ERROR: 需要 OPENCODE_W_TEST_DB 指向真实 opencode.db');
}
try {
  accessSync(dbPath, constants.R_OK);
} catch {
  fail(`ERROR: 需要 OPENCODE_W_TEST_DB 指向真实 opencode.db（当前路径不可读: ${dbPath}）`);
}

const result = spawnSync(
  'cargo',
  [
    'test',
    '--release',
    'projection_golden_real_db',
    '--',
    '--ignored',
    '--nocapture',
  ],
  {
    cwd: resolve('src-tauri'),
    stdio: 'inherit',
    env: { ...process.env },
  },
);

if (result.error) {
  fail(`ERROR: 无法启动 cargo: ${result.error.message}`);
}

process.exit(result.status ?? 1);
