**English** | [简体中文](README.md)

# OpenCode-W

> Turn your OpenCode session history into engineering assets you can clean up, analyze, and back up.

> **Community tool, not officially affiliated with [OpenCode](https://github.com/anomalyco/opencode).**

## Download

- [Download for macOS](https://github.com/WebbLee94/OpenCode-W/releases/latest)
- [Download for Windows](https://github.com/WebbLee94/OpenCode-W/releases/latest)
- [Download for Linux](https://github.com/WebbLee94/OpenCode-W/releases/latest)

| Platform | Package | Notes |
|---|---|---|
| macOS Apple Silicon | `.dmg` | M1/M2/M3/M4 |
| macOS Intel | `.dmg` | x86_64 |
| Windows x64 | `.exe` / `.msi` | Unsigned; SmartScreen may require approval |
| Linux x64 | `.AppImage` / `.deb` | AppImage recommended |

> All downloads point to the [latest Releases page](https://github.com/WebbLee94/OpenCode-W/releases/latest).

## 30-Second Quick Start

1. Download the installer for your platform
2. Open OpenCode-W
3. It auto-detects your local `opencode.db`
4. See the dashboard and start reviewing and cleaning up

## Core Value

- **Storage attribution (v1.6 preview)**: See which sessions, projects, and message types take up space, so you know what to clean before you act.
- **Cost / ROI**: Token usage, cost, and model trends at a glance—make AI coding spend decisions with data.
- **Safe cleanup & backup**: Preview before cleanup, confirm before execution, and keep backups recoverable—treat session history as manageable engineering assets.

> Compatibility: Supports OpenCode v1 / v2 / mixed databases, without modifying the database schema.

> Install note: macOS/Windows may show an unsigned-app warning on first launch. See [Installation Notes](#installation-notes).

## ✨ Features

![Dashboard](docs/images/preview.gif)

- 📊 **Dashboard** — Session assets, token usage, cost overview, and tool rankings. See your AI coding picture at a glance.
- 💬 **Session Browser** — Full parent/child session chains from request to delivery, with keyboard navigation.
- 📝 **Message Viewer** — Native conversation rendering to replay your coding process like a game review; full-text search finds key solutions in seconds.
- 🧹 **Cleanup Wizard** — Multiple cleanup strategies with preview-then-confirm flow, 3-second safety countdown, and VACUUM to reclaim disk space.
- 💾 **Backup & Restore** — One-click backup, version management, and disaster recovery. Build a "git commit" habit for your session data.

## 🎯 Why OpenCode-W?

A generic SQLite browser can open any database—but it doesn't understand OpenCode's schema. OpenCode-W is built specifically for OpenCode:

| What you need | Generic tools | OpenCode-W |
|---|---|---|
| Know how much you spent | ❌ No AI cost concept | ✅ Token-to-cost conversion with trend charts |
| Find that debugging conversation | ⚠️ Write SQL by hand | ✅ Full-text search + parent/child session hierarchy |
| Understand AI's internal work | ❌ 12 Part types are hard to read | ✅ Native parsing with type-based tabs |
| Clean old data safely | ❌ DELETE runs immediately, no undo | ✅ Preview → Confirm → 3-second countdown |
| Works out of the box | ⚠️ Pick a file and know the schema | ✅ Auto-detects `opencode.db`, ready on launch |
| Manage all historical sessions | ⚠️ TUI `/sessions` shows only the last 30 days | ✅ Browse, search, rename, delete, and migrate sessions from any time |

> 💡 **About OpenCode session visibility**: OpenCode TUI `/sessions` is limited by a 30-day window ([known issue](https://github.com/anomalyco/opencode/issues/16270)). Sessions outside that range are not visible or operable in the TUI, but the data is still in the database. **OpenCode-W has no such limit**—browse, search, rename, delete, and migrate historical sessions of any age, filling the gap in those scenarios.

👤 **Who is it for?** Developers who use OpenCode heavily every week, want to understand cost and efficiency, and want to move from "coding by feel" to "engineering with data."

## Installation Notes

- Download the installer for your platform from [Releases](https://github.com/WebbLee94/OpenCode-W/releases/latest).
- On macOS, if you see "cannot be verified" on first launch, go to **System Settings → Privacy & Security** and click **Open Anyway**.
- On Windows, if SmartScreen appears, confirm the source is this project's Releases before continuing.
- More detailed unsigned-install guidance will be added in a future release.

## Run from Source

### Requirements

- macOS 12.0+, Windows 10+, Linux (x64)
- Node.js 22.5+ (development/testing; `npm run generate-fixture*` depends on built-in `node:sqlite`)
- Rust 1.77.2+ (Tauri v2 backend build)

### Local Development

```bash
# 1. Get the source code (clone from GitHub) and enter the directory
#    Repo: https://github.com/WebbLee94/OpenCode-W

# 2. Install frontend dependencies
npm install

# 3. Generate test data (optional)
npm run generate-fixture

# 4. Start Tauri dev mode
npm run tauri:dev

# 5. Build the desktop app
npm run tauri:build
```

> 💡 Since v1.3.0, the app migrated from Electron 42 to Tauri v2 and **no longer depends on the Electron runtime**. The backend uses Rust + `rusqlite` instead of Node.js `node:sqlite`, eliminating `NODE_MODULE_VERSION` errors. `npm run tauri:dev` compiles Rust and launches the app window automatically; the first run may take a while to download Cargo crates.

## 🛠️ Tech Stack

- **Desktop framework**: Tauri v2 (Rust backend)
- **Frontend**: React 18 + TypeScript 5
- **Database**: `rusqlite` (Rust bindings over the SQLite C library, bundled build)
- **IPC**: Tauri `invoke()` + command routing
- **Styling**: Tailwind CSS 4
- **Charts**: Recharts
- **Build tools**: Vite 5 + Tauri CLI
- **Cross-platform**: macOS arm64 / macOS x64 (Intel) / Windows x64 / Linux x64

## 📁 Project Structure

```
OpenCode-W/
├── src-tauri/          # Rust backend
│   ├── src/
│   │   ├── main.rs    # Entry + Tauri Builder
│   │   ├── db.rs      # DbState (Mutex<Option<Connection>>)
│   │   ├── security.rs # Path/URL/extension validation
│   │   ├── models/    # DTO type definitions
│   │   └── commands/  # IPC command handlers
│   │       ├── analytics.rs  # Dashboard aggregation
│   │       ├── sessions.rs   # Session CRUD
│   │       ├── messages.rs   # Message queries + full-text search
│   │       ├── todos.rs      # Todo tab
│   │       ├── cleanup.rs    # Cleanup operations
│   │       └── backup.rs     # Backup & restore
│   ├── Cargo.toml
│   └── tauri.conf.json
├── src/                # Frontend renderer (React)
│   ├── main.tsx        # React entry
│   ├── App.tsx         # Routing + sidebar layout
│   ├── features/       # Feature modules
│   │   ├── dashboard/  # Dashboard
│   │   ├── sessions/   # Session browser
│   │   ├── messages/   # Message viewer
│   │   ├── cleanup/    # Cleanup wizard
│   │   └── backup/     # Backup & restore
│   ├── components/     # Shared UI components
│   └── lib/            # Utilities
│       ├── ipc.ts      # Tauri invoke wrapper
│       └── format.ts   # Formatting helpers
├── shared/             # Shared types and constants
└── test-data/          # Test data and fixture generation
```

## 💡 FAQ

### Q: What if I get compile errors after upgrading Rust?

A: Run `cargo clean` and rebuild. If the error is LLVM-related, make sure your system `ar` is compatible (a known macOS arm64 issue; you can skip the `[lib]` target and build the binary crate directly).

### Q: Disk space didn't drop after cleanup?

A: Run VACUUM or restart the app.

### Q: Where are backup files stored?

A: By default in `~/.opencode-w/backups/`.

## 🔧 Database Driver

The backend uses the `rusqlite` crate (`bundled` feature), which statically compiles the SQLite C library into the Rust binary.

- Zero runtime dependency, zero ABI risk, synchronous API
- API shape is close to `better-sqlite3` / `node:sqlite` (`prepare`/`run`/`get`/`all`)
