import { db, AUDITED } from './db.js';

// Carrying the change history across an Excel export → import.
//
// An import rebuilds resources, projects, allocations etc., so every row gets a NEW id. The history, though,
// refers to rows by id. So the export also writes a "History Keys" sheet — for each current row, its id and a
// signature built from what a person would recognise it by (a project's job number + name, a resource's name,
// a requirement's project + role + FTE + dates, …). After the import the same signatures are worked out for
// the rebuilt rows, which gives old id → new id, and the history is rewritten onto the new ids.
// Ids of things that no longer exist (deleted before the export) become negative: they keep their place in
// the history without ever colliding with a real row.

const norm = (s) => (s ?? '').toString().trim().toLowerCase();

/** every current row of the tables people look history up on: [{ tbl, id, sig }] */
export function captureKeys() {
  const out = [];
  const projSig = new Map(), engSig = new Map();
  for (const p of db.prepare('SELECT id, job_number, name FROM projects').all()) {
    const sig = `${norm(p.job_number)}|${norm(p.name)}`; projSig.set(p.id, sig); out.push({ tbl: 'projects', id: p.id, sig });
  }
  for (const e of db.prepare('SELECT id, name FROM engineers').all()) { const sig = norm(e.name); engSig.set(e.id, sig); out.push({ tbl: 'engineers', id: e.id, sig }); }
  for (const r of db.prepare('SELECT id, name FROM roles').all()) out.push({ tbl: 'roles', id: r.id, sig: norm(r.name) });
  const P = (id) => projSig.get(id) ?? '', E = (id) => engSig.get(id) ?? '';
  for (const r of db.prepare('SELECT * FROM requirements').all()) {
    out.push({ tbl: 'requirements', id: r.id, sig: `${P(r.project_id)}|${norm(r.role)}|${r.required_fte}|${r.start_date}|${r.end_date}` });
  }
  const weeks = new Map();
  for (const w of db.prepare('SELECT * FROM role_line_weeks WHERE percent > 0 ORDER BY line_id, week_start').all()) {
    weeks.set(w.line_id, `${weeks.get(w.line_id) ?? ''}${w.week_start}:${w.percent};`);
  }
  for (const l of db.prepare('SELECT * FROM role_lines').all()) {
    out.push({ tbl: 'role_lines', id: l.id, sig: `${P(l.project_id)}|${norm(l.role)}|${E(l.engineer_id)}|${weeks.get(l.id) ?? ''}` });
  }
  for (const a of db.prepare('SELECT * FROM allocations').all()) {
    out.push({ tbl: 'allocations', id: a.id, sig: `${E(a.engineer_id)}|${P(a.project_id)}|${a.start_date ?? ''}|${a.end_date ?? ''}|${a.percent}|${norm(a.role)}|${norm(a.task_name)}` });
  }
  for (const tbl of ['leave', 'unavailability']) {
    for (const r of db.prepare(`SELECT * FROM ${tbl}`).all()) out.push({ tbl, id: r.id, sig: `${E(r.engineer_id)}|${norm(r.type)}|${r.start_date}|${r.end_date}` });
  }
  return out.sort((a, b) => (a.tbl < b.tbl ? -1 : a.tbl > b.tbl ? 1 : a.id - b.id));
}

const LOG_COLS = ['at', 'batch', 'user', 'user_name', 'label', 'kind', 'tbl', 'row_key', 'action', 'project_id', 'engineer_id', 'line_id', 'old', 'new', 'restored_at'];
/** the whole change log, oldest first */
export const captureLog = () => db.prepare(`SELECT ${LOG_COLS.join(', ')} FROM audit_log ORDER BY id`).all();

/**
 * Replace the change log with `rows` (from the imported file, or the log as it was before the import), moved
 * onto the ids the rebuilt rows now have. `idMap` = buildIdMap(captureKeys() from where those rows were written).
 */
/** old id → new id ("table:oldId" → newId), by matching signatures; identical signatures pair up in id order */
export function buildIdMap(oldKeys) {
  const fresh = new Map();
  for (const k of captureKeys()) { const key = `${k.tbl}\u0000${k.sig}`; let q = fresh.get(key); if (!q) fresh.set(key, (q = [])); q.push(k.id); }
  const idMap = new Map();
  for (const k of oldKeys || []) {
    const q = fresh.get(`${k.tbl}\u0000${k.sig}`);
    if (q && q.length) idMap.set(`${k.tbl}:${Number(k.id)}`, q.shift());
  }
  return idMap;
}

// ---- manual row order (rows dragged into place on the Allocation grid / Project demand) ----
// Saved on the project as JSON arrays of row keys: E<resource id>, L<open role id>, R<requirement id>, plus
// N<role>#n and G<role>, which carry no id. The ids are re-issued by an import, so the keys are moved too.
const projectSig = (job, name) => `${norm(job)}|${norm(name)}`;
/** every project's manual orders, keyed by the project's signature: [{ sig, grid, demand }] */
export function captureOrders() {
  return db.prepare('SELECT job_number, name, grid_order, demand_order FROM projects WHERE grid_order IS NOT NULL OR demand_order IS NOT NULL').all()
    .map((p) => ({ sig: projectSig(p.job_number, p.name), grid: p.grid_order, demand: p.demand_order }));
}
export const orderSig = projectSig;
/** put the orders back on the rebuilt projects, with their row keys moved onto the new ids */
export function applyOrders(orders, idMap) {
  const TBL = { E: 'engineers', L: 'role_lines', R: 'requirements' };
  const fix = (json) => {
    let keys; try { keys = JSON.parse(json || 'null'); } catch { keys = null; }
    if (!Array.isArray(keys)) return null;
    const out = [];
    for (const k of keys.map(String)) {
      const tbl = TBL[k[0]];
      if (!tbl || !/^\d+$/.test(k.slice(1))) { out.push(k); continue; }   // N… / G… keys name a role, not a row
      const id = idMap.get(`${tbl}:${Number(k.slice(1))}`);
      if (id != null) out.push(k[0] + id);                                // (a row that no longer exists drops out)
    }
    return out.length ? JSON.stringify(out) : null;
  };
  const bySig = new Map(db.prepare('SELECT id, job_number, name FROM projects').all().map((p) => [projectSig(p.job_number, p.name), p.id]));
  const upd = db.prepare('UPDATE projects SET grid_order = ?, demand_order = ? WHERE id = ?');
  let n = 0;
  for (const o of orders || []) {
    const pid = bySig.get(o.sig);
    if (!pid) continue;
    const g = fix(o.grid), d = fix(o.demand);
    if (g || d) { upd.run(g, d, pid); n++; }
  }
  return n;
}

export function replaceLog(rows, idMap) {
  const m = (tbl, v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return v;
    if (n < 0) return n;                                   // already marked as "no longer exists"
    return idMap.get(`${tbl}:${n}`) ?? -n;
  };
  const fixRow = (tbl, json) => {
    if (!json) return null;
    let o; try { o = JSON.parse(json); } catch { return json; }
    if (AUDITED[tbl]?.key.length === 1 && AUDITED[tbl].key[0] === 'id' && 'id' in o) o.id = m(tbl, o.id);
    if ('project_id' in o) o.project_id = m('projects', o.project_id);
    if ('engineer_id' in o) o.engineer_id = m('engineers', o.engineer_id);
    if ('line_id' in o) o.line_id = m('role_lines', o.line_id);
    if (tbl === 'engineers' && 'manager_id' in o) o.manager_id = m('engineers', o.manager_id); // (a project's manager is a user — unchanged)
    return JSON.stringify(o);
  };
  const fixKey = (tbl, key) => {
    const k = String(key ?? '');
    if (tbl === 'import' || !AUDITED[tbl]) return k;
    if (tbl === 'role_line_weeks') { const i = k.indexOf('|'); return `${m('role_lines', k.slice(0, i))}${k.slice(i)}`; }
    if (tbl === 'project_rates') { const i = k.indexOf('|'); return `${m('projects', k.slice(0, i))}${k.slice(i)}`; }
    return String(m(tbl, k));
  };
  const ins = db.prepare(`INSERT INTO audit_log(${LOG_COLS.join(', ')}) VALUES(${LOG_COLS.map(() => '?').join(', ')})`);
  db.transaction(() => {
    db.exec('DELETE FROM audit_log');
    for (const r of rows) {
      if (!r.tbl || !r.at || !r.action) continue;
      ins.run(
        String(r.at), String(r.batch ?? ''), r.user ?? null, r.user_name ?? null, r.label ?? null,
        r.kind ? (String(r.kind).startsWith('x-') ? String(r.kind) : `x-${r.kind}`) : '', // 'x-' = came through an import: shown as before, but not restorable (the rows it removed had other ids)
        r.tbl, fixKey(r.tbl, r.row_key), r.action,
        m('projects', r.project_id), m('engineers', r.engineer_id), m('role_lines', r.line_id),
        fixRow(r.tbl, r.old), fixRow(r.tbl, r.new), r.restored_at ?? null,
      );
    }
  })();
  return rows.length;
}
