// IPC channel name constants shared between main and renderer processes

// Query channels (read-only)
export const IPC_CHANNELS = {
  // Dashboard
  DASHBOARD_OVERVIEW: 'dashboard:overview',
  DASHBOARD_OLDER_DATA: 'dashboard:older-data',
  DASHBOARD_TOKENS: 'dashboard:tokens',
  DASHBOARD_TOOL_RANKING: 'dashboard:toolRanking',
  DASHBOARD_SKILL_USAGE: 'dashboard:skillUsage',
  DASHBOARD_MODEL_RANKING: 'dashboard:modelRanking',
  DASHBOARD_PROVIDER_STATS: 'dashboard:providerStats',
  DASHBOARD_PROJECT_RANKING: 'dashboard:projectRanking',
  DASHBOARD_SESSION_TREND: 'dashboard:sessionTrend',
  DASHBOARD_COST_TREND: 'dashboard:costTrend',
  DASHBOARD_MESSAGE_TREND: 'dashboard:messageTrend',
  DASHBOARD_REFRESH_ATTRIBUTION: 'dashboard:refreshAttribution',

  // Sessions
  SESSIONS_LIST: 'sessions:list',
  SESSIONS_DETAIL: 'sessions:detail',
  SESSIONS_PROJECTS: 'sessions:projects',
  SESSIONS_DELETE: 'sessions:delete',
  SESSIONS_CHILDREN: 'sessions:children',
  SESSIONS_RENAME: 'sessions:rename',
  SESSIONS_MOVE: 'sessions:move',

  // Messages
  MESSAGES_LIST: 'messages:list',
  MESSAGES_DETAIL: 'messages:detail',
  MESSAGES_LIST_BY_PARENT: 'messages:list-by-parent',
  MESSAGES_SEARCH: 'messages:search',

  // Search index（FTS5 sidecar）
  SEARCH_INDEX_STATUS: 'search:index-status',
  SEARCH_ENSURE_INDEX: 'search:ensure-index',

  // Operations
  CLEANUP_PREVIEW: 'cleanup:preview',
  CLEANUP_EXECUTE: 'cleanup:execute',
  DATABASE_VACUUM: 'database:vacuum',
  DATABASE_CHECKPOINT: 'database:checkpoint',
  DATABASE_OPEN: 'database:open',
  DATABASE_INFO: 'database:info',
  DATABASE_HEALTH: 'database:health',
  DATABASE_INTEGRITY_CHECK: 'database:integrityCheck',
  DATABASE_COMPAT_REPORT: 'database:compat-report',

  // Dialog
  DIALOG_OPEN_FILE: 'dialog:openFile',
  DIALOG_OPEN_DIRECTORY: 'dialog:openDirectory',

  // Shell
  SHELL_OPEN_EXTERNAL: 'shell:openExternal',
  SHELL_REVEAL_DATABASE_DIRECTORY: 'shell:revealDatabaseDirectory',

  // Backup
  BACKUP_CREATE: 'backup:create',
  BACKUP_LIST: 'backup:list',
  BACKUP_RESTORE: 'backup:restore',
  BACKUP_DELETE: 'backup:delete',
  BACKUP_PREVIEW: 'backup:preview',

  // Todos — 仅保留会话详情页内嵌 Tab 所需的 by-parent
  TODOS_BY_PARENT: 'todos:by-parent',

  // Session Share — 仅保留会话详情页所需的单条查询
  SESSION_SHARE_GET: 'session-share:get',

  // Storage attribution（体积归因）
  STORAGE_OVERVIEW: 'storage:overview',
  STORAGE_PROJECTS: 'storage:by-project',
  STORAGE_SESSIONS: 'storage:by-session',
  STORAGE_PART_TYPES: 'storage:by-part-type',
  STORAGE_CAPABILITIES: 'storage:capabilities',

  // ROI 与质量分析（v1.7）
  ROI_SNAPSHOT: 'roi:snapshot',
  ROI_SESSIONS: 'roi:sessions',
  ROI_DOCTOR: 'roi:doctor',

  // 事件：搜索索引构建进度
  SEARCH_EVENT_INDEX_PROGRESS: 'search:index-progress',
} as const;
