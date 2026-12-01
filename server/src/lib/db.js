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

    -- teams (departments) a user is allowed to see / oversee, beyond their own team
    CREATE TABLE IF NOT EXISTS user_teams (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      team    TEXT NOT NULL,
      PRIMARY KEY (user_id, team)
    );

    -- charge-out (billing) rate per role, per project ($/day). role '' = the project default rate.
    CREATE TABLE IF NOT EXISTS project_rates (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      role       TEXT NOT NULL DEFAULT '',
      rate       REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id, role)
    );

    -- a project's rotation roster: work on_weeks then off_weeks (R&R), phased from anchor_date (a Monday).
    CREATE TABLE IF NOT EXISTS rosters (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
      on_weeks    INTEGER NOT NULL DEFAULT 2,
      off_weeks   INTEGER NOT NULL DEFAULT 1,
      anchor_date TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- per-person participation in a roster, with their own cycle offset / span / percent / role.
    CREATE TABLE IF NOT EXISTS roster_members (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      roster_id    INTEGER NOT NULL REFERENCES rosters(id) ON DELETE CASCADE,
      engineer_id  INTEGER NOT NULL REFERENCES engineers(id) ON DELETE CASCADE,
      offset_weeks INTEGER NOT NULL DEFAULT 0,
      start_date   TEXT,
      end_date     TEXT,
      percent      INTEGER NOT NULL DEFAULT 100,
      role         TEXT,
      UNIQUE (roster_id, engineer_id)
    );

    -- A planned role on a project's allocation grid. engineer_id NULL = still OPEN (unfilled): its hours live in
    -- role_line_weeks and count as "unfilled" resource need. Once a resource is assigned the hours move to that
    -- person's allocations and the line stays as a marker of which role they are filling.
    CREATE TABLE IF NOT EXISTS role_lines (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      role        TEXT NOT NULL,
      engineer_id INTEGER REFERENCES engineers(id) ON DELETE CASCADE,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- % of one person needed on an open role line, per week (week_start is the Monday)
    CREATE TABLE IF NOT EXISTS role_line_weeks (
      line_id    INTEGER NOT NULL REFERENCES role_lines(id) ON DELETE CASCADE,
      week_start TEXT NOT NULL,
      percent    INTEGER NOT NULL,
      PRIMARY KEY (line_id, week_start)
    );
    CREATE INDEX IF NOT EXISTS idx_role_lines_proj ON role_lines(project_id);

    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `);

  // --- migrations for databases created before these columns existed ---
  ensureColumn('engineers', 'work_days', "work_days TEXT NOT NULL DEFAULT '1,2,3,4,5'");
  ensureColumn('engineers', 'department', "department TEXT NOT NULL DEFAULT 'Engineering'");
  ensureColumn('allocations', 'role', 'role TEXT');
  ensureColumn('projects', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  ensureColumn('projects', 'brief', 'brief TEXT');  // short description of the project, shown on the pipeline PDF
  // how likely a FUTURE PROSPECTS project is to go ahead (0–100); its allocations count toward load at this weight
  ensureColumn('projects', 'confidence', 'confidence INTEGER NOT NULL DEFAULT 100');
  ensureColumn('users', 'engineer_id', 'engineer_id INTEGER REFERENCES engineers(id)'); // link a login to their resource record
  ensureColumn('projects', 'manager_id', 'manager_id INTEGER REFERENCES users(id)');    // the user who manages the project
  ensureColumn('engineers', 'cost_rate', 'cost_rate REAL NOT NULL DEFAULT 0');          // internal cost ($/day)
  ensureColumn('engineers', 'manager_id', 'manager_id INTEGER REFERENCES engineers(id)'); // reports-to (drives direct-report cost visibility)
  // Roster cycle as a selectable day grid: cycle_weeks rows × 7 days, on_days a Mon-anchored bitmask
  // ('1' = worked). Default = 2 weeks on / 1 off, all 7 days. (Supersedes the on_weeks/off_weeks columns.)
  ensureColumn('rosters', 'cycle_weeks', 'cycle_weeks INTEGER NOT NULL DEFAULT 3');
  ensureColumn('rosters', 'on_days', "on_days TEXT NOT NULL DEFAULT '111111111111110000000'");

  // Relabel legacy access levels onto the four-level model (idempotent — no-op once migrated).
  db.exec(`
    UPDATE users SET role='leadership' WHERE role='admin';
    UPDATE users SET role='manager'    WHERE role='pm';
    UPDATE users SET role='employee'   WHERE role='viewer';
  `);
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
