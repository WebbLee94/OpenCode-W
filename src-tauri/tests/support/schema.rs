//! 12 种 Part 测试夹具的 DDL 常量。
//!
//! 来源：
//! - v1 `session` / `message` / `part`：与 `schema::fixtures::v1_schema` 及真实库一致；
//! - v2 `session_v2` / `session_message`：与真实 v2.1.2 库一致；
//! - `session_part` / `event` / `event_sequence`：**逐字取自真实库 `sqlite_master`**
//!   （只读采样，2026-12），包含 `event.created` 列与两个索引
//!   `event_aggregate_type_seq_idx`、`event_aggregate_seq_idx`。
//!
//! 夹具只用合成文本，不含任何真实用户内容。

/// v1 旧表：`session` / `message` / `part` 及真实索引。
pub const V1_DDL: &str = r#"
CREATE TABLE session (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    parent_id TEXT,
    slug TEXT NOT NULL,
    directory TEXT NOT NULL,
    title TEXT NOT NULL,
    version TEXT NOT NULL,
    share_url TEXT,
    summary_additions INTEGER,
    summary_deletions INTEGER,
    summary_files INTEGER,
    summary_diffs TEXT,
    revert TEXT,
    permission TEXT,
    time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL,
    time_compacting INTEGER,
    time_archived INTEGER,
    workspace_id TEXT,
    path TEXT,
    agent TEXT,
    model TEXT,
    cost REAL DEFAULT 0 NOT NULL,
    tokens_input INTEGER DEFAULT 0 NOT NULL,
    tokens_output INTEGER DEFAULT 0 NOT NULL,
    tokens_reasoning INTEGER DEFAULT 0 NOT NULL,
    tokens_cache_read INTEGER DEFAULT 0 NOT NULL,
    tokens_cache_write INTEGER DEFAULT 0 NOT NULL,
    metadata TEXT
);

CREATE TABLE message (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL,
    data TEXT NOT NULL
);
CREATE INDEX message_session_time_created_id_idx
    ON message (session_id, time_created, id);

CREATE TABLE part (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL,
    data TEXT NOT NULL
);
CREATE INDEX part_session_idx ON part (session_id);
CREATE INDEX part_message_id_id_idx ON part (message_id, id);
"#;

/// v2 表：`session_v2` / `session_message` / `kv` 及索引。
pub const V2_DDL: &str = r#"
CREATE TABLE session_v2 (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    workspace_id TEXT,
    parent_id TEXT,
    fork_session_id TEXT,
    fork_boundary TEXT,
    slug TEXT NOT NULL,
    directory TEXT NOT NULL,
    path TEXT,
    title TEXT,
    version TEXT NOT NULL,
    share_url TEXT,
    summary_additions INTEGER,
    summary_deletions INTEGER,
    summary_files INTEGER,
    summary_diffs TEXT,
    metadata TEXT,
    cost REAL DEFAULT 0 NOT NULL,
    tokens_input INTEGER DEFAULT 0 NOT NULL,
    tokens_output INTEGER DEFAULT 0 NOT NULL,
    tokens_reasoning INTEGER DEFAULT 0 NOT NULL,
    tokens_cache_read INTEGER DEFAULT 0 NOT NULL,
    tokens_cache_write INTEGER DEFAULT 0 NOT NULL,
    revert TEXT,
    permission TEXT,
    agent TEXT,
    model TEXT,
    time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL,
    time_compacting INTEGER,
    time_archived INTEGER,
    time_suspended INTEGER,
    resume_attempts INTEGER DEFAULT 0 NOT NULL,
    time_idle INTEGER,
    time_viewed INTEGER,
    idle_outcome TEXT
);

CREATE TABLE session_message (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    type TEXT NOT NULL,
    seq INTEGER NOT NULL,
    time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL,
    data TEXT NOT NULL
);
CREATE UNIQUE INDEX session_message_session_seq_idx
    ON session_message (session_id, seq);
CREATE INDEX session_message_session_type_seq_idx
    ON session_message (session_id, type, seq);
CREATE INDEX session_message_session_time_created_id_idx
    ON session_message (session_id, time_created, id);
CREATE INDEX session_message_time_created_idx ON session_message (time_created);

CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL
);
"#;

/// `session_part`：逐字对齐真实库（复合主键 + 两个 CASCADE 外键）。
pub const SESSION_PART_DDL: &str = r#"
CREATE TABLE session_part (
    message_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    type TEXT NOT NULL,
    call_id TEXT,
    time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL,
    data TEXT NOT NULL,
    CONSTRAINT session_part_pk PRIMARY KEY (message_id, ordinal),
    CONSTRAINT fk_session_part_message_id_session_message_id_fk
        FOREIGN KEY (message_id) REFERENCES session_message (id) ON DELETE CASCADE,
    CONSTRAINT fk_session_part_session_id_session_v2_id_fk
        FOREIGN KEY (session_id) REFERENCES session_v2 (id) ON DELETE CASCADE
);
CREATE INDEX session_part_session_message_idx
    ON session_part (session_id, message_id, ordinal);
"#;

/// `event` / `event_sequence`：逐字对齐真实库 DDL（含 `created` 列与两个索引）。
pub const EVENT_DDL: &str = r#"
CREATE TABLE event_sequence (
    aggregate_id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    owner_id TEXT
);

CREATE TABLE event (
    id TEXT PRIMARY KEY,
    aggregate_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    data TEXT NOT NULL,
    created INTEGER DEFAULT 0 NOT NULL,
    CONSTRAINT fk_event_aggregate_id_event_sequence_aggregate_id_fk
        FOREIGN KEY (aggregate_id) REFERENCES event_sequence (aggregate_id) ON DELETE CASCADE
);

CREATE INDEX event_aggregate_type_seq_idx ON event (aggregate_id, type, seq);
CREATE UNIQUE INDEX event_aggregate_seq_idx ON event (aggregate_id, seq);
"#;
