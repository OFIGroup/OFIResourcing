import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// DB file location: configurable for Docker volume, defaults to server/data/app.db
const dataDir = process.env.DATA_DIR || path.resolve(__dirname, '../../data');
fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, 'app.db');

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      email         TEXT UNIQUE NOT NULL,
      name          TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'viewer',  -- admin | pm | viewer
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS engineers (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      email       TEXT,
      role_title  TEXT,
      capacity    REAL NOT NULL DEFAULT 1.0,   -- FTE; 1.0 = 100% available
      is_external INTEGER NOT NULL DEFAULT 0,
      active      INTEGER NOT NULL DEFAULT 1,
      color       TEXT,
      sort_order  INTEGER NOT NULL DEFAULT 0,
      work_days   TEXT NOT NULL DEFAULT '1,2,3,4,5', -- ISO weekdays worked (Mon=1..Sun=7)
      department  TEXT NOT NULL DEFAULT 'Engineering'
    );

    CREATE TABLE IF NOT EXISTS projects (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      job_number    TEXT,
      name          TEXT NOT NULL,
      pm            TEXT,
      site          TEXT,
      category      TEXT,
      status        TEXT,
      hard_deadline TEXT,
      color         TEXT,
      sort_order    INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS allocations (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      engineer_id      INTEGER REFERENCES engineers(id) ON DELETE CASCADE,
      project_id       INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      task_name        TEXT,
      role             TEXT,                          -- role this allocation fills (matched to requirements)
      percent          INTEGER NOT NULL DEFAULT 100,  -- 100 = full-time on this task
      start_date       TEXT,                          -- YYYY-MM-DD (null = unscheduled backlog)
      end_date         TEXT,
      percent_complete INTEGER NOT NULL DEFAULT 0,
      status           TEXT,
      comments         TEXT,
      predecessors     TEXT,
      updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
      updated_by       TEXT
    );

    CREATE TABLE IF NOT EXISTS leave (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      engineer_id     INTEGER REFERENCES engineers(id) ON DELETE CASCADE,
      type            TEXT,
      description     TEXT,
      start_date      TEXT NOT NULL,
      end_date        TEXT NOT NULL,
      percent         INTEGER NOT NULL DEFAULT 100,
      approval_status TEXT DEFAULT 'Submitted',  -- Submitted | Approved | Declined
      approver        TEXT,
      comments        TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- per-role, time-phased resource demand for a project (FTE)
    CREATE TABLE IF NOT EXISTS requirements (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id   INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      role         TEXT,                              -- null/blank = any role (total demand)
      required_fte REAL NOT NULL DEFAULT 1.0,
      start_date   TEXT NOT NULL,
      end_date     TEXT NOT NULL,
      note         TEXT
    );

    -- lightweight ad-hoc unavailability (sick, out today, etc.), separate from formal leave
    CREATE TABLE IF NOT EXISTS unavailability (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      engineer_id INTEGER REFERENCES engineers(id) ON DELETE CASCADE,
      type        TEXT NOT NULL DEFAULT 'Sick',       -- Sick | Personal | Other
      start_date  TEXT NOT NULL,
      end_date    TEXT NOT NULL,
      percent     INTEGER NOT NULL DEFAULT 100,
      note        TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      created_by  TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_alloc_eng  ON allocations(engineer_id);
    CREATE INDEX IF NOT EXISTS idx_alloc_proj ON allocations(project_id);
    CREATE INDEX IF NOT EXISTS idx_leave_eng  ON leave(engineer_id);
    CREATE INDEX IF NOT EXISTS idx_req_proj   ON requirements(project_id);
    CREATE INDEX IF NOT EXISTS idx_unavail_eng ON unavailability(engineer_id);

    -- managed list of role types (so requirements & allocations match on the same vocabulary)
    CREATE TABLE IF NOT EXISTS roles (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT UNIQUE NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    -- delays/breaks inserted into a project (so they can be listed, resized or removed later)
    CREATE TABLE IF NOT EXISTS delays (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      from_date  TEXT NOT NULL,
      days       INTEGER NOT NULL,
      mode       TEXT NOT NULL DEFAULT 'extend',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `);

  // --- migrations for databases created before these columns existed ---
  ensureColumn('engineers', 'work_days', "work_days TEXT NOT NULL DEFAULT '1,2,3,4,5'");
  ensureColumn('engineers', 'department', "department TEXT NOT NULL DEFAULT 'Engineering'");
  ensureColumn('allocations', 'role', 'role TEXT');
  ensureColumn('projects', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
}

function ensureColumn(table, col, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

export function getMeta(key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}
export function setMeta(key, value) {
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
