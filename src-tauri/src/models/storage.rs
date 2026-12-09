use serde::{Deserialize, Serialize};

use crate::schema::SchemaMode;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCapabilities {
    pub mode: SchemaMode,
    pub has_event: bool,
    pub has_session_part: bool,
    pub has_todo: bool,
    pub has_project: bool,
    pub has_fts: bool,
    pub has_blob: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum StorageMeasurement {
    Fast,
    Computing,
    Exact,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCategory {
    pub key: String,
    pub label: String,
    pub bytes: i64,
    pub share_percent: f64,
    pub available: bool,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageOverview {
    pub file_bytes: i64,
    pub wal_bytes: i64,
    pub total_bytes: i64,
    pub freelist_bytes: i64,
    pub page_bytes: i64,
    pub categories: Vec<StorageCategory>,
    pub measurement: StorageMeasurement,
    pub computed_at: i64,
    pub partial: bool,
    #[serde(default)]
    pub refreshing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageProjectRow {
    pub project_id: Option<String>,
    pub project_name: String,
    pub session_count: i64,
    pub message_bytes: i64,
    pub part_bytes: i64,
    pub archive_bytes: i64,
    pub total_bytes: i64,
    pub drillable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSessionRow {
    pub session_id: String,
    pub title: String,
    pub project_id: Option<String>,
    pub message_count: i64,
    pub message_bytes: i64,
    pub part_bytes: i64,
    pub reclaimable_bytes: i64,
    pub archive_bytes: i64,
    pub last_active: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSessionPage {
    pub rows: Vec<StorageSessionRow>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoragePartTypeRow {
    pub part_type: String,
    pub source: String,
    pub count: i64,
    pub unique_bytes: i64,
}
