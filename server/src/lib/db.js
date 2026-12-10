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

// ---- change history (audit) ----------------------------------------------------------------------------
// Every insert / update / delete on the tables below is recorded in audit_log by database triggers, so no
// write path can be missed. The triggers ask these functions who is making the change: the request
// middleware (lib/audit.js) sets the context just before each handler runs (handlers are synchronous).
export const auditCtx = { on: 1, user: 'system', name: 'System', label: 'System', kind: '', batch: `sys-${Date.now().toString(36)}` };
let auditSeq = 0;
/** start a new change set: everything written until the next call shares one batch id */
export function setAuditContext({ user, name, label, kind } = {}) {
  auditCtx.user = user || 'system'; auditCtx.name = name || ''; auditCtx.label = label || ''; auditCtx.kind = kind || '';
  auditCtx.batch = `${Date.now().toString(36)}-${(auditSeq++).toString(36)}`;
}
/** run fn with row-level logging switched off (bulk rebuilds such as the Excel import) */
export function withoutAudit(fn) { const prev = auditCtx.on; auditCtx.on = 0; try { return fn(); } finally { auditCtx.on = prev; } }
db.function('audit_on', () => auditCtx.on);
db.function('audit_user', () => auditCtx.user);
db.function('audit_name', () => auditCtx.name);
db.function('audit_label', () => auditCtx.label);
db.function('audit_kind', () => auditCtx.kind);
db.function('audit_batch', () => auditCtx.batch);

// table → its key column(s), and SQL for the project / resource / role line a row belongs to (@ = OLD or NEW)
export const AUDITED = {
  engineers:       { key: ['id'], eng: '@.id' },
  projects:        { key: ['id'], proj: '@.id' },
  roles:           { key: ['id'] },
  allocations:     { key: ['id'], proj: '@.project_id', eng: '@.engineer_id' },
  requirements:    { key: ['id'], proj: '@.project_id' },
  role_lines:      { key: ['id'], proj: '@.project_id', eng: '@.engineer_id', line: '@.id' },
  role_line_weeks: { key: ['line_id', 'week_start'], proj: '(SELECT project_id FROM role_lines WHERE id = @.line_id)', line: '@.line_id' },
  leave:           { key: ['id'], eng: '@.engineer_id' },
  unavailability:  { key: ['id'], eng: '@.engineer_id' },
  delays:          { key: ['id'], proj: '@.project_id' },
  rosters:         { key: ['id'], proj: '@.project_id' },
  roster_members:  { key: ['id'], proj: '(SELECT project_id FROM rosters WHERE id = @.roster_id)', eng: '@.engineer_id' },
  project_rates:   { key: ['project_id', 'role'], proj: '@.project_id' },
};
// columns that change on every save and say nothing about what was changed
export const AUDIT_NOISE = new Set(['updated_at', 'updated_by', 'created_at', 'created_by', 'grid_order', 'demand_order']); // (row order is a view setting, not a change to the project)

function installAudit() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      at          TEXT NOT NULL,     -- UTC, ISO 8601
      batch       TEXT NOT NULL,     -- one user action (request) = one batch
      user        TEXT, user_name TEXT,
      label       TEXT,              -- what the user did, e.g. "Edited requirement"
      kind        TEXT,              -- 'delete' / 'grid': its deletions can be restored from the recycle bin
      tbl         TEXT NOT NULL, row_key TEXT NOT NULL,
      action      TEXT NOT NULL,     -- insert | update | delete | note
      project_id  INTEGER, engineer_id INTEGER, line_id INTEGER,
      old         TEXT, new TEXT,    -- the whole row as JSON, before and after
      restored_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_audit_row   ON audit_log(tbl, row_key);
    CREATE INDEX IF NOT EXISTS idx_audit_proj  ON audit_log(project_id);
    CREATE INDEX IF NOT EXISTS idx_audit_eng   ON audit_log(engineer_id);
    CREATE INDEX IF NOT EXISTS idx_audit_line  ON audit_log(line_id);
    CREATE INDEX IF NOT EXISTS idx_audit_batch ON audit_log(batch);
  `);
  const head = `INSERT INTO audit_log(at, batch, user, user_name, label, kind, tbl, row_key, action, project_id, engineer_id, line_id, old, new)
                VALUES(strftime('%Y-%m-%dT%H:%M:%fZ','now'), audit_batch(), audit_user(), audit_name(), audit_label(), audit_kind()`;
  for (const [tbl, cfg] of Object.entries(AUDITED)) {
    const cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map((c) => c.name);
    if (!cols.length) continue;
    const row = (p) => `json_object(${cols.map((c) => `'${c}', ${p}.${c}`).join(', ')})`;
    const key = (p) => cfg.key.map((c) => `${p}.${c}`).join(` || '|' || `);
    const ref = (expr, p) => (expr ? expr.replace(/@/g, p) : 'NULL');
    const refs = (p) => `${ref(cfg.proj, p)}, ${ref(cfg.eng, p)}, ${ref(cfg.line, p)}`;
    const changed = cols.filter((c) => !AUDIT_NOISE.has(c)).map((c) => `OLD.${c} IS NOT NEW.${c}`).join(' OR ');
    // (re)created on every start so new columns are picked up
    db.exec(`
      DROP TRIGGER IF EXISTS audit_${tbl}_ins;
      DROP TRIGGER IF EXISTS audit_${tbl}_upd;
      DROP TRIGGER IF EXISTS audit_${tbl}_del;
      CREATE TRIGGER audit_${tbl}_ins AFTER INSERT ON ${tbl} WHEN audit_on() = 1 BEGIN
        ${head}, '${tbl}', ${key('NEW')}, 'insert', ${refs('NEW')}, NULL, ${row('NEW')});
      END;
      CREATE TRIGGER audit_${tbl}_upd AFTER UPDATE ON ${tbl} WHEN audit_on() = 1 AND (${changed}) BEGIN
        ${head}, '${tbl}', ${key('NEW')}, 'update', ${refs('NEW')}, ${row('OLD')}, ${row('NEW')});
      END;
      CREATE TRIGGER audit_${tbl}_del BEFORE DELETE ON ${tbl} WHEN audit_on() = 1 BEGIN
        ${head}, '${tbl}', ${key('OLD')}, 'delete', ${refs('OLD')}, ${row('OLD')}, NULL);
      END;
    `);
  }
  purgeAudit();
}

// History is kept for 30 days (the same window a deleted item can be restored in), so the log stays small.
// Run at start-up and then periodically (index.js), since the server can stay up for weeks.
export const AUDIT_KEEP_DAYS = 30;
export function purgeAudit() {
  return db.prepare(`DELETE FROM audit_log WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ','now', ?)`).run(`-${AUDIT_KEEP_DAYS} days`).changes;
}

/** a one-line entry for something that isn't a row change (e.g. an Excel import replaced the data) */
export function auditNote(tbl, data) {
  db.prepare(`INSERT INTO audit_log(at, batch, user, user_name, label, kind, tbl, row_key, action, new)
              VALUES(strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?, ?, ?, ?, ?, ?, '', 'note', ?)`)
    .run(auditCtx.batch, auditCtx.user, auditCtx.name, auditCtx.label, auditCtx.kind, tbl, JSON.stringify(data ?? {}));
}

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
  // Which kind of resource a role is — 'Engineering' or 'Project' (more later, e.g. 'Administration'). The
  // Pipeline Overview totals demand by it. First time round, roles with "Project" in the name start in Project.
  const hadRoleGroup = db.prepare('PRAGMA table_info(roles)').all().some((c) => c.name === 'role_group');
  ensureColumn('roles', 'role_group', "role_group TEXT NOT NULL DEFAULT 'Engineering'");
  if (!hadRoleGroup) db.exec("UPDATE roles SET role_group = 'Project' WHERE name LIKE '%Project%'");
  // what a required / planned role will be doing ("Drawing reviews") — on an allocation it is task_name
  ensureColumn('requirements', 'task', 'task TEXT');
  ensureColumn('role_lines', 'task', 'task TEXT');
  // rows dragged into a manual order on the Allocation grid / Project demand (JSON arrays of row keys)
  ensureColumn('projects', 'grid_order', 'grid_order TEXT');
  ensureColumn('projects', 'demand_order', 'demand_order TEXT');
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

  installAudit(); // last: the triggers are built from each table's final column list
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
