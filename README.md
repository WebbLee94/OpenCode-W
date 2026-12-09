[English](README.en.md) | **简体中文**

# OpenCode-W

> 把 OpenCode 的历史会话变成可清理、可分析、可备份的工程资产。

> **社区工具，与 [OpenCode](https://github.com/anomalyco/opencode) 没有正式关联.**

## 下载

- [下载 macOS 版](https://github.com/WebbLee94/OpenCode-W/releases/latest)
- [下载 Windows 版](https://github.com/WebbLee94/OpenCode-W/releases/latest)
- [下载 Linux 版](https://github.com/WebbLee94/OpenCode-W/releases/latest)

| 平台 | 包 | 说明 |
|---|---|---|
| macOS Apple Silicon | `.dmg` | M1/M2/M3/M4 |
| macOS Intel | `.dmg` | x86_64 |
| Windows x64 | `.exe` / `.msi` | 未签名，SmartScreen 需放行 |
| Linux x64 | `.AppImage` / `.deb` | AppImage 优先 |

> 所有下载均指向 [Releases 最新版](https://github.com/WebbLee94/OpenCode-W/releases/latest)。

## 30 秒上手

1. 下载对应平台的安装包
2. 打开 OpenCode-W
3. 自动检测本机 `opencode.db`
4. 看到仪表盘，开始复盘与清理

## 核心价值

- **体积归因**：看清哪些会话、项目和消息内容占用了存储空间，清理前先知道“该清什么、能回收多少”。
- **成本 / ROI**：Token、成本与模型使用趋势一眼可见，用数据判断 AI 编程投入产出。
- **安全清理与备份**：清理前预览确认，备份可恢复，把历史会话当成可管理的工程资产。

> 兼容说明：支持 OpenCode v1 / v2 / 混合库，不修改数据库结构。

> 安装提示：macOS/Windows 首次打开可能遇到未签名拦截，见 [安装说明](#安装说明)。

## ✨ 功能特性

![Dashboard](docs/images/preview.gif)

- 📊 **仪表盘** — 会话资产、Token 消耗、成本水位、工具排行，Dashboard 一眼看清 AI 编程全貌
- 💬 **会话浏览** — 父子会话完整工艺链，从需求到交付每一步都在这里，支持键盘导航
- 📝 **消息查看** — 原生对话流渲染，像复盘棋局一样回溯编程过程；全文搜索一秒定位关键方案
- 🧹 **清理向导** — 多种清理策略，先预览再确认，3 秒倒计时安全回收，VACUUM 释放磁盘空间
- 💾 **备份恢复** — 一键备份、版本管理、灾难恢复，像 Git commit 一样养成定期存档习惯

## 🔒 数据安全

- ✅ **读取路径不写数据**：浏览、统计、搜索只执行 SELECT；连接池以读写模式打开以支持 WAL 与进程内 TEMP VIEW。应用不建表、不改表、不建持久索引、不写 `kv`；删除/清理只在「预览 → 确认」后执行。

## 🎯 为什么选择 OpenCode-W？

通用 SQLite 浏览器能打开任何数据库——但不懂 OpenCode 的 Schema。OpenCode-W 专为 OpenCode 打造：

| 你想要 | 通用工具 | OpenCode-W |
|--------|---------|------------|
| 知道花了多少钱 | ❌ 没有 AI 成本概念 | ✅ Token → 成本实时换算，趋势图一目了然 |
| 找到那轮调试对话 | ⚠️ 手写 SQL 搜 | ✅ 全文搜索 + 父子会话层级展开 |
| 看懂 AI 的内部运作 | ❌ 12 种 Part 类型看不懂 | ✅ 原生解析，按类型分 Tab 展示 |
| 安全清理旧数据 | ❌ DELETE 即执行，无后悔药 | ✅ 预览 → 确认 → 3 秒倒计时 |
| 开箱即用 | ⚠️ 需要选文件、懂 Schema | ✅ 自动检测 opencode.db，打开就用 |
| 管理全部历史会话 | ⚠️ TUI /sessions 仅显示近 30 天 | ✅ 任意时间会话的浏览、搜索、重命名、删除、迁移目录 |

> 💡 **关于 OpenCode 的会话可见性**：OpenCode TUI 的 `/sessions` 受 30 天时间窗口限制（[已知问题](https://github.com/anomalyco/opencode/issues/16270)），超出该范围的会话在 TUI 中不可见、不可操作。但这些数据仍在数据库中。**OpenCode-W 没有这个限制**——浏览、搜索、重命名、删除任意时间的历史会话，补全 OpenCode 在这些场景下的能力缺口。

👤 **谁适合用？** 每周用 OpenCode 产生数十上百次 AI 对话、想看清花费和效率、希望从「凭感觉写」进阶到「凭数据工程」的开发者。

## 安装说明

从 [Releases](https://github.com/WebbLee94/OpenCode-W/releases/latest) 下载对应平台安装包。建议优先选择与你系统匹配的最新正式版。

### macOS（未签名应用）

1. 打开下载的 `.dmg`，将 OpenCode-W 拖入“应用程序”。
2. 首次打开若提示“无法验证开发者”或应用已被阻止打开：打开「系统设置 → 隐私与安全性」，在底部找到 OpenCode-W 的提示，点击「仍要打开」，再按提示确认一次。
3. 该拦截来自 macOS Gatekeeper 对未签名应用的检查，不代表安装包本身有异常；请确认下载来源为本项目 Releases。

### Windows（未签名应用）

1. 运行下载的 `.exe` 或 `.msi` 安装包。
2. 若出现 Windows SmartScreen 提示“Windows 已保护你的电脑”：点击「更多信息」，再点击「仍要运行」。
3. 该拦截来自 SmartScreen 对未签名应用的检查；请确认下载来源为本项目 Releases。

### Linux

1. 优先使用 `.AppImage`：下载后执行 `chmod +x OpenCode-W-*.AppImage`，再运行该文件。
2. 也可使用 `.deb` 包在 Debian / Ubuntu 系统安装。
3. 若系统提示无法执行或缺少桌面集成支持，请先确认文件有可执行权限，并参考发行版对 AppImage 的支持说明。

### 校验与安全说明

- 校验文件：Release 发布后由发布流水线提供 `SHA256SUMS`（若对应版本尚未附带该文件，以发布页实际资产为准；后续补充时会在 Releases 中更新）。
- 未签名安装不影响应用的数据安全：OpenCode-W 以只读方式分析本机 OpenCode 数据，删除/清理等破坏性操作都需要你预览并确认后才会执行。

## 从源码运行

### 系统要求

- macOS 12.0+, Windows 10+, Linux (x64)
- Node.js 22.5 或更高版本（开发/测试；`npm run generate-fixture*` 依赖内置 `node:sqlite`）
- Rust 1.77.2 或更高版本（Tauri v2 后端编译）

### 本地启动

```bash
# 1. 克隆仓库
git clone https://github.com/WebbLee94/OpenCode-W.git
cd OpenCode-W

# 2. 安装前端依赖
npm install

# 3. 生成测试数据（可选）
npm run generate-fixture

# 4. 启动 Tauri 开发模式
npm run tauri:dev

# 5. 打包桌面应用
npm run tauri:build
```

> 💡 v1.3.0 起已从 Electron 42 迁移到 Tauri v2，**不再依赖 Electron 运行时**。后端使用 Rust + `rusqlite` 替代 Node.js `node:sqlite`，彻底告别 `NODE_MODULE_VERSION` 报错。`npm run tauri:dev` 会自动编译 Rust 后拉起应用窗口，首次启动可能需要下载 Cargo crate。

## 🛠️ 技术栈

- **桌面框架**: Tauri v2（Rust 后端）
- **前端**: React 18 + TypeScript 5
- **数据库**: `rusqlite`（基于 SQLite C 库的 Rust 绑定，bundled 编译）
- **IPC 通信**: Tauri `invoke()` + 命令路由
- **样式**: Tailwind CSS 4
- **图表**: Recharts
- **构建工具**: Vite 5 + Tauri CLI
- **跨平台**: macOS arm64 / macOS x64 (Intel) / Windows x64 / Linux x64

## 📁 项目结构

```
OpenCode-W/
├── src-tauri/          # Rust 后端代码
│   ├── src/
│   │   ├── main.rs    # 入口 + Tauri Builder
│   │   ├── db.rs      # DbState (Mutex<Option<Connection>>)
│   │   ├── security.rs # 路径/URL/扩展名校验
│   │   ├── models/    # DTO 类型定义
│   │   └── commands/  # IPC 命令处理器
│   │       ├── analytics.rs  # Dashboard 数据聚合
│   │       ├── sessions.rs   # 会话 CRUD
│   │       ├── messages.rs   # 消息查询 + 全文搜索
│   │       ├── todos.rs      # 待办 Tab
│   │       ├── cleanup.rs    # 清理操作
│   │       └── backup.rs     # 备份恢复
│   ├── Cargo.toml
│   └── tauri.conf.json
├── src/                # 前端渲染进程 (React)
│   ├── main.tsx        # React 入口
│   ├── App.tsx         # 路由 + 侧边栏布局
│   ├── features/       # 功能模块
│   │   ├── dashboard/  # 仪表盘
│   │   ├── sessions/   # 会话浏览
│   │   ├── messages/   # 消息查看
│   │   ├── cleanup/    # 清理向导
│   │   └── backup/     # 备份恢复
│   ├── components/     # 共享 UI 组件
│   └── lib/            # 工具函数
│       ├── ipc.ts      # Tauri invoke 封装
│       └── format.ts   # 格式化工具
├── shared/             # 共享类型和常量
└── test-data/          # 测试数据和夹具生成
```

## 💡 常见问题

### Q: 升级 Rust 后遇到编译错误怎么办？

A: 运行 `cargo clean` 清除缓存后重新编译。如果报错与 LLVM 相关，确保系统 `ar` 兼容（macOS arm64 已知问题，可跳过 `[lib]` 目标直接构建 binary crate）。

### Q: 清理后空间未释放怎么办？

A: 运行 VACUUM 或重启应用。

### Q: 备份文件存储在哪里？

A: 默认存储在 `~/.opencode-w/backups/` 目录。

## 🔧 数据库驱动

后端使用 `rusqlite` crate（`bundled` 特性），将 SQLite C 库静态编译进 Rust 二进制。

- 零运行时依赖、零 ABI 风险、同步 API
- API 形态与 `better-sqlite3` / `node:sqlite` 几乎一致（`prepare`/`run`/`get`/`all`）
- 无需 Node.js `node:sqlite` 或 C++ 原生模块
- macOS arm64 已知限制：release 模式下 LLVM 归档器对超大 `.rlib` 文件存在 bug（已通过单一 binary crate 绕过）

## 🔒 代码签名

> ⚠️ **本仓库默认不包含代码签名证书**。
> macOS 用户首次打开会看到「无法验证开发者」提示，需在「系统设置 → 隐私与安全性」中点击「仍要打开」；Windows 会触发 SmartScreen 警告。生产环境分发建议自行配置苹果开发者证书。Tauri 打包使用 `tauri build --bundles dmg`（macOS）或 `--bundles msi`（Windows）。

### 自动更新签名（与代码签名无关）

应用内自动更新所需的 Tauri 更新器签名，仅在 **GitHub 发布（tag 推送）** 时由 CI 注入私钥生成 `.sig` 更新构件。

- ✅ **本地构建 / 他人 Pull 后构建**：`tauri.conf.json` 中 `createUpdaterArtifacts` 默认 `false`，`npm run tauri:build` 无需任何签名密钥即可出包。
- ✅ **运行期验签**：仓库已提交公开 `pubkey`，本地构建出的 App 仍能验证官方发布的更新。
- 🔑 **发布带自动更新的版本**：维护者需在仓库 **Secrets** 中配置 `TAURI_SIGNING_PRIVATE_KEY` 与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（Tauri 不读取 `.env`，必须是真实环境变量 / CI Secret）。

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！

## 📄 许可证

本项目采用 MIT 许可证 - 详见 [LICENSE](LICENSE) 文件。

## 👥 作者

- **Webb Lee** - [Webb Lee](https://github.com/webbLee94)

---

Made with ❤️ by [Webb Lee](https://github.com/webbLee94)
