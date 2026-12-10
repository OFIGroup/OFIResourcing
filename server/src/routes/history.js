import { Router } from 'express';
import { db, AUDITED, AUDIT_NOISE, AUDIT_KEEP_DAYS } from '../lib/db.js';
import { requireEditor, isLeadership } from '../lib/auth.js';
import { canSeeChargeout } from '../lib/rates.js';
import { addDays, dayOfWeek } from '../lib/dates.js';

// Change history ("who changed what") and the recycle bin. The rows come from audit_log, which database
// triggers fill on every insert / update / delete (see lib/db.js). One user action = one batch.
export const historyRouter = Router();

const BIN_DAYS = AUDIT_KEEP_DAYS;   // a deleted item can be restored for as long as its history is kept (30 days)
const RESTORE_ORDER = ['engineers', 'projects', 'roles', 'rosters', 'allocations', 'requirements', 'role_lines',
  'role_line_weeks', 'leave', 'unavailability', 'delays', 'roster_members', 'project_rates']; // parents first
const BIN_PRIORITY = ['projects', 'engineers', 'roles', 'requirements', 'role_lines', 'allocations', 'leave', 'unavailability'];

const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const daysAgoISO = (n) => new Date(Date.now() - n * 86400000).toISOString();

// ---- names for the ids found in old rows (the row may be gone by now — then its last logged state is used) ----
function lookups() {
  const eng = new Map(db.prepare('SELECT id, name FROM engineers').all().map((e) => [e.id, e.name]));
  const projLabel = (p) => `${p.job_number ? p.job_number + ' · ' : ''}${p.name}`;
  const proj = new Map(db.prepare('SELECT id, job_number, name FROM projects').all().map((p) => [p.id, projLabel(p)]));
  const users = new Map(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
  const lines = new Map(db.prepare('SELECT id, role FROM role_lines').all().map((l) => [l.id, l.role]));
  const lastLogged = db.prepare('SELECT COALESCE(new, old) j FROM audit_log WHERE tbl = ? AND row_key = ? ORDER BY id DESC LIMIT 1');
  const fromLog = (tbl, id) => parse(lastLogged.get(tbl, String(id))?.j);
  return {
    eng: (id) => (id == null ? '—' : eng.get(id) ?? fromLog('engineers', id)?.name ?? `resource #${id}`),
    proj: (id) => { if (id == null) return '—'; const p = proj.get(id); if (p) return p; const l = fromLog('projects', id); return l ? projLabel(l) : `project #${id}`; },
    user: (id) => (id == null ? '—' : users.get(id) ?? `user #${id}`),
    lineRole: (id) => lines.get(id) ?? fromLog('role_lines', id)?.role ?? 'open role',
  };
}

// ---- one batch's rows → the net change to each item (things created and removed within one action vanish) ----
const visibleDiff = (a, b) => Object.keys({ ...a, ...b }).filter((k) => !AUDIT_NOISE.has(k) && (a[k] ?? null) !== (b[k] ?? null));
function netItems(rows) {
  const groups = new Map();
  for (const r of rows) { const k = `${r.tbl}\u0000${r.row_key}`; let g = groups.get(k); if (!g) groups.set(k, (g = [])); g.push(r); }
  const out = [];
  for (const g of groups.values()) {
    const first = g[0], last = g[g.length - 1];
    if (first.action === 'note') { out.push({ tbl: first.tbl, key: first.row_key, action: 'note', before: null, after: parse(first.new) }); continue; }
    const before = first.action === 'insert' ? null : parse(first.old);
    const after = last.action === 'delete' ? null : parse(last.new);
    if (!before && !after) continue;
    if (before && after && !visibleDiff(before, after).length) continue;
    out.push({ tbl: first.tbl, key: first.row_key, action: !before ? 'added' : !after ? 'deleted' : 'changed', before, after,
      line_id: last.line_id ?? first.line_id });
  }
  return out;
}

// ---- wording ----
const yesNo = (v) => (v ? 'Yes' : 'No');
const FIELD = {
  engineer_id: ['Resource', (v, L) => L.eng(v)], project_id: ['Project', (v, L) => L.proj(v)],
  task_name: ['Task'], task: ['Task'], role: ['Role'], role_title: ['Role / discipline'], role_group: ['Resource group'],
  percent: ['Allocation %', (v) => `${v}%`], percent_complete: ['% complete', (v) => `${v}%`],
  required_fte: ['FTE'], start_date: ['Start'], end_date: ['Finish'], note: ['Note'], comments: ['Comments'], status: ['Status'],
  job_number: ['Job number'], name: ['Name'], pm: ['PM'], site: ['Site / client'], category: ['Category'], hard_deadline: ['Hard deadline'],
  color: ['Colour'], sort_order: ['Order'], brief: ['Brief'], confidence: ['Confidence', (v) => `${v}%`], archived: ['Archived', yesNo],
  email: ['Email'], capacity: ['Capacity (FTE)'], is_external: ['External', yesNo], active: ['Active', yesNo], work_days: ['Working days'],
  department: ['Department'], cost_rate: ['Cost rate ($/day)'], type: ['Type'], description: ['Description'],
  approval_status: ['Approval'], approver: ['Approver'], from_date: ['From'], days: ['Days'], mode: ['Mode'], rate: ['Rate ($/day)'],
  offset_weeks: ['Offset (weeks)'], predecessors: ['Predecessors'], cycle_weeks: ['Cycle (weeks)'], on_days: ['Roster days'], anchor_date: ['Roster start'],
};
const MANAGER = { projects: (v, L) => L.user(v), engineers: (v, L) => L.eng(v) }; // manager_id means different things
const show = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));
function fieldChange(tbl, k, a, b, L) {
  if (k === 'manager_id') { const f = MANAGER[tbl] || ((v) => v); return { field: tbl === 'projects' ? 'Project manager' : 'Reports to', from: a == null ? '—' : f(a, L), to: b == null ? '—' : f(b, L) }; }
  const [label, fmt] = FIELD[k] || [k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())];
  const f = (v) => (v === null || v === undefined || v === '' ? '—' : fmt ? fmt(v, L) : String(v));
  return { field: label, from: f(a), to: f(b) };
}
const dates = (r) => `${show(r.start_date)} → ${show(r.end_date)}`;
const TITLE = {
  allocations: (r, L) => ['Allocation', `${L.eng(r.engineer_id)} on ${L.proj(r.project_id)} · ${r.percent}% · ${dates(r)}${r.role ? ` · ${r.role}` : ''}`],
  requirements: (r, L) => ['Requirement', `${r.role || 'Any role'} · ${r.required_fte} FTE · ${dates(r)} · ${L.proj(r.project_id)}`],
  role_lines: (r, L) => (r.engineer_id == null
    ? ['Open role', `${r.role} · ${L.proj(r.project_id)}`]
    : ['Role', `${r.role} filled by ${L.eng(r.engineer_id)} · ${L.proj(r.project_id)}`]),
  projects: (r) => ['Project', `${r.job_number ? r.job_number + ' · ' : ''}${r.name}`],
  engineers: (r) => ['Resource', r.name],
  roles: (r) => ['Role type', r.name],
  leave: (r, L) => ['Leave', `${L.eng(r.engineer_id)} · ${r.type || 'Leave'} · ${dates(r)}`],
  unavailability: (r, L) => ['Time off', `${L.eng(r.engineer_id)} · ${r.type || 'Time off'} · ${dates(r)}`],
  delays: (r, L) => ['Delay', `${r.days} days from ${r.from_date} · ${L.proj(r.project_id)}`],
  rosters: (r, L) => ['Roster', L.proj(r.project_id)],
  roster_members: (r, L) => ['Roster member', L.eng(r.engineer_id)],
  project_rates: (r, L) => ['Charge-out rate', `${r.role || 'project default'} · ${L.proj(r.project_id)}`],
  import: () => ['Excel import', 'Resources, projects and allocations were replaced from a spreadsheet'],
};

const mondayOf = (iso) => { const dow = dayOfWeek(iso); return addDays(iso, -(dow === 0 ? 6 : dow - 1)); };
/**
 * A grid edit rewrites a person's bars (splits, trims, merges), which says little row by row. What the user did
 * was change some weeks' hours — so compare the % each week before and after, per person + project.
 */
function gridWeeks(items, L) {
  const groups = new Map();
  for (const it of items) {
    const r = it.after || it.before;
    const k = `${r.engineer_id}|${r.project_id}`;
    let g = groups.get(k); if (!g) groups.set(k, (g = { eng: r.engineer_id, proj: r.project_id, before: [], after: [] }));
    if (it.before && it.before.start_date && it.before.end_date) g.before.push(it.before);
    if (it.after && it.after.start_date && it.after.end_date) g.after.push(it.after);
  }
  const out = [];
  for (const g of groups.values()) {
    const all = [...g.before, ...g.after];
    if (!all.length) continue;
    const from = mondayOf(all.reduce((m, r) => (r.start_date < m ? r.start_date : m), all[0].start_date));
    const to = all.reduce((m, r) => (r.end_date > m ? r.end_date : m), all[0].end_date);
    const pct = (rows, wk) => { const end = addDays(wk, 6); let v = 0; for (const r of rows) if (r.start_date <= end && r.end_date >= wk) v = Math.max(v, r.percent); return v; };
    const changes = [];
    for (let wk = from; wk <= to; wk = addDays(wk, 7)) {
      const a = pct(g.before, wk), b = pct(g.after, wk);
      if (a !== b) changes.push({ field: `Week of ${wk}`, from: a ? `${a}%` : '—', to: b ? `${b}%` : '—' });
    }
    if (changes.length) out.push({ kind: 'Hours', title: `${L.eng(g.eng)} on ${L.proj(g.proj)}`, action: 'changed', changes });
  }
  return out;
}

/** net items of one batch → what the History list shows */
function describe(items, L, user, kind = '') {
  const seeRates = canSeeChargeout(user), seeCost = isLeadership(user);
  const out = [];
  if (kind === 'grid' || kind === 'x-grid') { // hours edited on the allocation grid: week-by-week, not bar-by-bar
    out.push(...gridWeeks(items.filter((i) => i.tbl === 'allocations'), L));
    items = items.filter((i) => i.tbl !== 'allocations');
  }
  const weeks = new Map(); // line id → the week-by-week changes of one open role, shown as a single item
  for (const it of items) {
    if (it.tbl === 'project_rates' && !seeRates) continue;
    if (it.tbl === 'role_line_weeks') {
      const id = it.line_id ?? (it.before || it.after).line_id;
      let w = weeks.get(id); if (!w) weeks.set(id, (w = []));
      const wk = (it.before || it.after).week_start;
      w.push({ field: `Week of ${wk}`, from: it.before ? `${it.before.percent}%` : '—', to: it.after ? `${it.after.percent}%` : '—' });
      continue;
    }
    const row = it.after || it.before || {};
    const [kind, title] = (TITLE[it.tbl] || (() => [it.tbl, it.key]))(row, L);
    let changes = [];
    if (it.action === 'changed') {
      changes = visibleDiff(it.before, it.after).filter((k) => !(k === 'cost_rate' && !seeCost))
        .map((k) => fieldChange(it.tbl, k, it.before[k], it.after[k], L));
      if (!changes.length) continue; // only a hidden field changed
    }
    out.push({ kind, title, action: it.action, changes });
  }
  for (const [id, w] of weeks) {
    w.sort((a, b) => (a.field < b.field ? -1 : 1));
    out.push({ kind: 'Open role hours', title: L.lineRole(id), action: 'changed', changes: w });
  }
  const rank = { deleted: 0, added: 1, changed: 2, note: 3 };
  return out.sort((a, b) => rank[a.action] - rank[b.action]);
}

// ---- recycle bin: what a batch deleted that can still be put back ----
// (prepared on first use: this module loads before the schema — and audit_log — exists on a brand-new database)
let batchStmt = null;
const batchRows = { all: (b) => (batchStmt ??= db.prepare('SELECT * FROM audit_log WHERE batch = ? ORDER BY id')).all(b) };
function binEntry(rows) {
  if (!rows.length) return null;
  const kind = rows[0].kind;
  if (kind !== 'delete' && kind !== 'grid') return null;              // only explicit removals, not moves / merges / imports
  if (rows[rows.length - 1].at < daysAgoISO(BIN_DAYS)) return null;   // past its 30 days
  if (rows.some((r) => r.action === 'delete' && r.restored_at)) return null; // already restored
  const net = netItems(rows);
  const deleted = net.filter((i) => i.action === 'deleted');
  if (!deleted.length) return null;
  // a grid edit that also added / changed hours only reshaped the bars — nothing was really removed
  if (kind === 'grid' && net.some((i) => i.tbl === 'allocations' && i.action !== 'deleted')) return null;
  return { deleted };
}

function scopeWhere(q) {
  const id = Number(q.id), deep = q.deep === '1' || q.deep === 'true';
  switch (q.scope) {
    case 'allocation': return ["(tbl IN ('allocations','role_lines') AND project_id = ? AND engineer_id = ?)", [Number(q.project_id), Number(q.engineer_id)]];
    case 'requirement': return ["(tbl = 'requirements' AND row_key = ?)", [String(id)]];
    case 'project_role': { // everything on one project in one role: its requirements, the people assigned and its open roles
      const pid = Number(q.project_id), role = String(q.role ?? '');
      const inRole = "((new IS NOT NULL AND COALESCE(json_extract(new, '$.role'), '') = ?) OR (old IS NOT NULL AND COALESCE(json_extract(old, '$.role'), '') = ?))";
      return [
        `((tbl IN ('allocations','requirements','role_lines') AND project_id = ? AND ${inRole})
          OR (tbl = 'role_line_weeks' AND line_id IN (SELECT line_id FROM audit_log WHERE tbl = 'role_lines' AND project_id = ? AND ${inRole})))`,
        [pid, role, role, pid, role, role],
      ];
    }
    case 'role_line': return ["((tbl = 'role_lines' AND row_key = ?) OR (tbl = 'role_line_weeks' AND line_id = ?))", [String(id), id]];
    case 'project': return deep
      // (an open role's weekly hours deleted along with the role carry no project of their own — reach them through the role)
      ? ["(project_id = ? OR (tbl = 'role_line_weeks' AND line_id IN (SELECT line_id FROM audit_log WHERE tbl = 'role_lines' AND project_id = ?)))", [id, id]]
      : ["(tbl = 'projects' AND row_key = ?)", [String(id)]];
    case 'engineer': return deep ? ['(engineer_id = ?)', [id]] : ["(tbl = 'engineers' AND row_key = ?)", [String(id)]];
    case 'role': return ["(tbl = 'roles' AND row_key = ?)", [String(id)]];
    case 'leave': return ["(tbl = 'leave' AND row_key = ?)", [String(id)]];
    case 'unavailability': return ["(tbl = 'unavailability' AND row_key = ?)", [String(id)]];
    case 'all': return ['(1 = 1)', []];
    default: return null;
  }
}

// GET /api/history?scope=…  → newest first: [{ batch, at, user, user_name, label, items: [{ kind, title, action, changes }], restorable }]
historyRouter.get('/', requireEditor, (req, res) => {
  const w = scopeWhere(req.query);
  if (!w) return res.status(400).json({ error: 'unknown scope' });
  const limit = Math.max(1, Math.min(300, Number(req.query.limit) || 100));
  const rows = db.prepare(`SELECT * FROM audit_log WHERE ${w[0]} ORDER BY id DESC LIMIT 6000`).all(...w[1]);
  const order = [], byBatch = new Map();
  for (const r of rows) { let g = byBatch.get(r.batch); if (!g) { byBatch.set(r.batch, (g = [])); order.push(r.batch); } g.unshift(r); } // back to oldest-first inside a batch
  const L = lookups();
  const out = [];
  for (const b of order) {
    const g = byBatch.get(b);
    const items = describe(netItems(g), L, req.user, g[0].kind);
    if (!items.length) continue;
    const last = g[g.length - 1];
    const hasDelete = items.some((i) => i.action === 'deleted');
    out.push({
      batch: b, at: last.at, user: last.user, user_name: last.user_name, label: last.label, items,
      restorable: hasDelete && !!binEntry(batchRows.all(b)),
      restored: g.some((r) => r.action === 'delete' && r.restored_at),
    });
    if (out.length >= limit) break;
  }
  res.json(out);
});

// GET /api/history/bin → what was deleted in the last 30 days and can be restored
historyRouter.get('/bin', requireEditor, (req, res) => {
  const batches = db.prepare(
    `SELECT batch FROM audit_log WHERE action = 'delete' AND restored_at IS NULL AND kind IN ('delete','grid') AND at >= ?
     GROUP BY batch ORDER BY MAX(id) DESC LIMIT 400`
  ).all(daysAgoISO(BIN_DAYS));
  const L = lookups();
  const out = [];
  for (const { batch } of batches) {
    const rows = batchRows.all(batch);
    const entry = binEntry(rows);
    if (!entry) continue;
    const items = describe(entry.deleted, L, req.user);
    if (!items.length) continue;
    const prio = (it) => { const i = BIN_PRIORITY.indexOf(it.tbl); return i < 0 ? 99 : i; };
    const main = entry.deleted.slice().sort((a, b) => prio(a) - prio(b))[0];
    const [kind, title] = (TITLE[main.tbl] || (() => [main.tbl, main.key]))(main.before, L);
    const last = rows[rows.length - 1];
    out.push({
      batch, at: last.at, user: last.user, user_name: last.user_name, label: last.label,
      title: `${kind}: ${title}`, count: entry.deleted.length,
      detail: items.map((i) => `${i.kind}: ${i.title}`).slice(0, 12),
      expires_at: new Date(new Date(last.at).getTime() + BIN_DAYS * 86400000).toISOString(),
    });
  }
  res.json(out);
});

// POST /api/history/restore { batch } → put back everything that action deleted
historyRouter.post('/restore', requireEditor, (req, res) => {
  const batch = String(req.body?.batch || '');
  const rows = batchRows.all(batch);
  if (!rows.length) return res.status(404).json({ error: 'Nothing found to restore' });
  const entry = binEntry(rows);
  if (!entry) return res.status(400).json({ error: `That can no longer be restored (already restored, or deleted more than ${BIN_DAYS} days ago)` });
  try {
    const result = db.transaction(() => {
      let restored = 0, skipped = 0;
      for (const tbl of RESTORE_ORDER) {
        const cols = db.prepare(`PRAGMA table_info(${tbl})`).all().map((c) => c.name);
        const keyCols = AUDITED[tbl].key;
        const exists = db.prepare(`SELECT 1 FROM ${tbl} WHERE ${keyCols.map((c) => `${c} = ?`).join(' AND ')}`);
        for (const it of entry.deleted.filter((d) => d.tbl === tbl)) {
          const row = it.before;
          if (exists.get(...keyCols.map((c) => row[c]))) { skipped++; continue; } // it is back already
          const use = cols.filter((c) => c in row);
          db.prepare(`INSERT INTO ${tbl}(${use.join(', ')}) VALUES(${use.map(() => '?').join(', ')})`).run(...use.map((c) => row[c]));
          restored++;
        }
      }
      db.prepare("UPDATE audit_log SET restored_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE batch = ? AND action = 'delete'").run(batch);
      return { restored, skipped };
    })();
    res.json(result);
  } catch (e) {
    const msg = String(e.message || e);
    res.status(400).json({
      error: /FOREIGN KEY/i.test(msg) ? 'It belonged to a project or resource that has since been deleted — restore that first.'
        : /UNIQUE/i.test(msg) ? 'Something with the same name already exists, so it can’t be put back as it was.'
          : msg,
    });
  }
});
