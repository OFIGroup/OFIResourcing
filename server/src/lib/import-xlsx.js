import xlsx from 'xlsx';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, initSchema, withoutAudit, auditNote } from './db.js';
import { excelToISO as toISO } from './dates.js';
import { applyOrders, buildIdMap, captureKeys, captureLog, captureOrders, orderSig, replaceLog } from './history-transfer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PALETTE = [
  '#4e79a7', '#59a14f', '#9c6dab', '#e15759', '#f28e2b', '#76b7b2',
  '#edc948', '#b07aa1', '#ff9da7', '#9c755f', '#86bcb6', '#d37295',
  '#a0cbe8', '#8cd17d', '#b6992d', '#499894', '#fabfd2', '#79706e',
];
function colorFor(i) {
  return PALETTE[i % PALETTE.length];
}

// Section headers that act as top-level categories rather than projects.
const CATEGORY_HINTS = ['OVERHEADS', 'CURRENT PROJECTS', 'FUTURE PROSPECTS', 'TRAINING REQUESTS'];

function cleanJob(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return String(Math.round(v));
  return String(v).trim();
}

/**
 * Parse the OFI resourcing workbook into { engineers, projects, allocations }.
 */
export function parseResourcing(filePath) {
  const wb = xlsx.readFile(filePath); // raw serials; excelToISO handles conversion
  const ws = wb.Sheets['OFI Engineering Resourcing'] || wb.Sheets[wb.SheetNames[0]];
  const rows = xlsx.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });

  // Header is row 1 (index 0): Site, PM, Job Number, Hard Deadline, Task Name,
  // Assigned To, % allocation, Start, Finish, Duration, % Complete, Comments, Status, Predecessors
  const COL = { site: 0, pm: 1, job: 2, deadline: 3, task: 4, assignee: 5, pct: 6, start: 7, finish: 8, dur: 9, complete: 10, comments: 11, status: 12, predecessors: 13 };

  const engineers = new Map();      // name -> {name, ...}
  const projects = [];              // {key, job_number, name, pm, site, category, deadline, status}
  const projectByKey = new Map();
  const allocations = [];

  let currentCategory = null;
  let currentProject = null;

  const ensureProject = (job, name, pm, site, deadline, status) => {
    const key = (job || '') + '|' + (name || '');
    if (projectByKey.has(key)) return projectByKey.get(key);
    const p = {
      key,
      job_number: job,
      name: name || (job ? `Job ${job}` : 'Unassigned'),
      pm: pm || null,
      site: site || null,
      category: currentCategory,
      hard_deadline: deadline ? toISO(deadline) : null,
      status: status || null,
    };
    projects.push(p);
    projectByKey.set(key, p);
    return p;
  };

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const get = (c) => {
      const v = row[c];
      return v === null || v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v;
    };
    const site = get(COL.site);
    const pm = get(COL.pm);
    const job = cleanJob(get(COL.job));
    const task = get(COL.task) ? String(get(COL.task)).trim() : null;
    const assignee = get(COL.assignee) ? String(get(COL.assignee)).trim() : null;
    const pctRaw = get(COL.pct);
    const start = get(COL.start);
    const finish = get(COL.finish);
    const complete = get(COL.complete);
    const comments = get(COL.comments) ? String(get(COL.comments)).trim() : null;
    const status = get(COL.status) ? String(get(COL.status)).trim() : null;
    const predecessors = get(COL.predecessors) ? String(get(COL.predecessors)).trim() : null;

    if (!task && !assignee && !job) continue; // blank spacer row

    if (assignee) {
      // ----- ALLOCATION ROW -----
      // External / placeholder detection
      const isExternal = /advanced mechanix/i.test(assignee);
      if (!engineers.has(assignee)) {
        engineers.set(assignee, { name: assignee, is_external: isExternal ? 1 : 0 });
      }
      // Project context: own job number wins, else inherit current project.
      let proj;
      if (job) {
        proj = ensureProject(job, currentProject?.name || task, pm, site, null, status);
      } else if (currentProject) {
        proj = currentProject;
      } else {
        proj = ensureProject(null, currentCategory || 'General', pm, site, null, null);
      }
      const pct = pctRaw === null ? 100 : Math.round(Number(pctRaw) * 100);
      allocations.push({
        engineer: assignee,
        projectKey: proj.key,
        task_name: task,
        percent: Number.isFinite(pct) ? pct : 100,
        start_date: start ? toISO(start) : null,
        end_date: finish ? toISO(finish) : null,
        percent_complete: complete ? Math.round(Number(complete) * 100) : 0,
        status,
        comments,
        predecessors,
      });
      continue;
    }

    if (job && !assignee) {
      // ----- PROJECT HEADER -----
      currentProject = ensureProject(job, task, pm, site, get(COL.deadline), status);
      continue;
    }

    if (task && !job && !assignee) {
      // ----- SECTION / CATEGORY or job-less project header -----
      const upper = task.toUpperCase();
      const looksCategory = CATEGORY_HINTS.some((h) => upper.includes(h)) || (upper === task && task.split(' ').length <= 3);
      if (looksCategory) {
        currentCategory = task;
        currentProject = null;
      } else {
        currentProject = ensureProject(null, task, pm, site, get(COL.deadline), status);
      }
    }
  }

  return {
    engineers: [...engineers.values()],
    projects,
    allocations,
  };
}

// flexible column getter (case-insensitive header match against a list of aliases)
function rowGet(row, names) {
  for (const k of Object.keys(row)) {
    const lk = k.toLowerCase().trim();
    if (names.some((n) => lk === n)) return row[k];
  }
  return null;
}
// the Monday of the week an ISO date falls in
function mondayOfISO(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() - (dow === 0 ? 6 : dow - 1));
  return dt.toISOString().slice(0, 10);
}
function pctVal(v) {
  if (v === null || v === undefined || v === '') return 100;
  const n = Number(v);
  if (!Number.isFinite(n)) return 100;
  return Math.round(n <= 2 ? n * 100 : n); // fractions (0.5) vs whole percents (50)
}

/** Parse the optional extra sheets (null if absent). */
export function parseExtras(filePath) {
  const wb = xlsx.readFile(filePath);
  const read = (name) => (wb.Sheets[name] ? xlsx.utils.sheet_to_json(wb.Sheets[name], { raw: true, defval: null }) : null);
  return {
    leave: read('Leave'), unavailability: read('Unavailability'), requirements: read('Requirements'),
    resources: read('Resources'), projects: read('Projects'), roles: read('Roles'), delays: read('Delays'),
    projectRates: read('Project Rates'), rosters: read('Rosters'), rosterMembers: read('Roster Members'),
    roleLines: read('Role Lines'),
  };
}

/**
 * Import parsed data into the database. Wipes existing engineers/projects/allocations.
 * Leave / Unavailability / Requirements are replaced only if those sheets are present.
 */
export function importResourcing(filePath, opts = {}) {
  // The change history travels with the data: taken from the file's "Change History" sheet when it has one
  // (an export from v2.8 on), otherwise the history already here is kept. Either way the import re-issues
  // every row id, so the history is moved onto the new ids afterwards (see lib/history-transfer.js).
  // The manual row orders (rows dragged into place) travel the same way: from the file's Projects sheet when it
  // has the columns, otherwise the orders already here are kept.
  const fromFile = readHistorySheets(filePath);
  const here = { log: captureLog(), keys: captureKeys(), orders: captureOrders() };
  const fileOrders = fromFile ? readOrderColumns(filePath) : null; // (their row keys only make sense with the file's own History Keys)
  const result = withoutAudit(() => importResourcingRows(filePath, opts));
  const fileMap = fromFile ? buildIdMap(fromFile.keys) : null, hereMap = buildIdMap(here.keys);
  result.historyEntries = fromFile ? replaceLog(fromFile.log, fileMap) : replaceLog(here.log, hereMap);
  result.rowOrders = withoutAudit(() => (fileOrders ? applyOrders(fileOrders, fileMap) : applyOrders(here.orders, hereMap)));
  auditNote('import', result);
  return result;
}

/** the Projects sheet's "Grid Row Order" / "Demand Row Order" columns, or null when the file predates them */
function readOrderColumns(filePath) {
  const ws = xlsx.readFile(filePath).Sheets['Projects'];
  if (!ws) return null;
  const rows = xlsx.utils.sheet_to_json(ws, { raw: true, defval: null });
  if (!rows.length || !('Grid Row Order' in rows[0])) return null;
  return rows.filter((r) => r['Grid Row Order'] || r['Demand Row Order'])
    .map((r) => ({ sig: orderSig(r['Job Number'], r['Project Name']), grid: r['Grid Row Order'] ? String(r['Grid Row Order']) : null, demand: r['Demand Row Order'] ? String(r['Demand Row Order']) : null }));
}

function readHistorySheets(filePath) {
  const wb = xlsx.readFile(filePath);
  const hs = wb.Sheets['Change History'], ks = wb.Sheets['History Keys'];
  if (!hs || !ks) return null;
  const text = (v) => (v === null || v === undefined || v === '' ? null : String(v));
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const log = xlsx.utils.sheet_to_json(hs, { raw: true, defval: null }).map((r) => ({
    at: text(r['At (UTC)']), batch: text(r['Batch']), user: text(r['User']), user_name: text(r['User Name']), label: text(r['What']),
    kind: text(r['Kind']), tbl: text(r['Table']), row_key: text(r['Row Key']) ?? '', action: text(r['Action']),
    project_id: num(r['Project ID']), engineer_id: num(r['Resource ID']), line_id: num(r['Line ID']),
    old: text(r['Before']), new: text(r['After']), restored_at: text(r['Restored At']),
  }));
  const keys = xlsx.utils.sheet_to_json(ks, { raw: true, defval: null })
    .map((r) => ({ tbl: text(r['Table']), id: num(r['ID']), sig: text(r['Signature']) ?? '' }))
    .filter((k) => k.tbl && k.id != null);
  return { log, keys };
}

function importResourcingRows(filePath, opts = {}) {
  const details = opts.details !== false; // include Resources/Projects/Roles detail sheets unless explicitly disabled
  initSchema();
  const data = parseResourcing(filePath);
  const extras = parseExtras(filePath);

  const tx = db.transaction(() => {
    // A login can be linked to a resource (users.engineer_id, no cascade). Left in place, that link makes
    // DELETE FROM engineers fail with "FOREIGN KEY constraint failed". Remember who each login was linked to,
    // unlink, and re-link to the same person (by name, then email) once the resources are back.
    const linkedLogins = db.prepare(
      `SELECT u.id AS user_id, e.name, e.email FROM users u JOIN engineers e ON e.id = u.engineer_id`
    ).all();
    db.exec('UPDATE users SET engineer_id = NULL WHERE engineer_id IS NOT NULL');

    db.exec('DELETE FROM allocations; DELETE FROM projects; DELETE FROM engineers;');

    const insEng = db.prepare(
      `INSERT INTO engineers(name, email, is_external, color, sort_order) VALUES(?,?,?,?,?)`
    );
    // The schedule's "Assigned To" is written as a bare email (so it resolves in Smartsheet). Build an
    // email→name map from the Resources sheet so an emailed assignee maps back to the real person on import.
    const emailToName = new Map();
    if (extras.resources) for (const r of extras.resources) {
      const nm = (rowGet(r, ['name', 'employee name', 'engineer']) || '').toString().trim();
      const em = (rowGet(r, ['email']) || '').toString().trim().toLowerCase();
      if (nm && em) emailToName.set(em, nm);
    }
    const resolveName = (tok) => { const s = (tok || '').toString().trim(); return s.includes('@') && emailToName.has(s.toLowerCase()) ? emailToName.get(s.toLowerCase()) : s; };

    const engId = new Map(); // keyed by BOTH the assignee token (may be an email) and the real name
    data.engineers
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((e, i) => {
        const token = e.name, real = resolveName(token);
        if (engId.has(real)) { engId.set(token, engId.get(real)); return; }
        const email = String(token).includes('@') ? String(token).trim() : null;
        const info = insEng.run(real, email, e.is_external, colorFor(i), i);
        engId.set(real, info.lastInsertRowid);
        engId.set(token, info.lastInsertRowid);
      });

    const insProj = db.prepare(
      `INSERT INTO projects(job_number, name, pm, site, category, status, hard_deadline, color, sort_order)
       VALUES(?,?,?,?,?,?,?,?,?)`
    );
    const projId = new Map();
    data.projects.forEach((p, i) => {
      const info = insProj.run(p.job_number, p.name, p.pm, p.site, p.category, p.status, p.hard_deadline, colorFor(i + 3), i);
      projId.set(p.key, info.lastInsertRowid);
    });

    const insAlloc = db.prepare(
      `INSERT INTO allocations(engineer_id, project_id, task_name, role, percent, start_date, end_date, percent_complete, status, comments, predecessors, updated_by)
       VALUES(?,?,?,?,?,?,?,?,?,?,?, 'import')`
    );
    let scheduled = 0;
    for (const a of data.allocations) {
      const eid = engId.get(a.engineer);
      const pid = projId.get(a.projectKey);
      if (!eid || !pid) continue;
      // the spreadsheet's task name is effectively the role (e.g. "Senior Engineer", "Drafting")
      insAlloc.run(eid, pid, a.task_name, a.task_name, a.percent, a.start_date, a.end_date, a.percent_complete, a.status, a.comments, a.predecessors);
      if (a.start_date && a.end_date) scheduled++;
    }

    // (Roles are a curated standard list — we no longer add raw task names to it on import.)

    // ---- optional extra sheets ----
    let nextOrder = data.engineers.length;
    const ensureEng = (name) => {
      if (!name) return null;
      if (engId.has(name)) return engId.get(name);
      const info = insEng.run(name, null, 0, colorFor(nextOrder), nextOrder);
      nextOrder++;
      engId.set(name, info.lastInsertRowid);
      return info.lastInsertRowid;
    };
    const jobToIds = new Map();   // job number → every project with that number
    const nameToIds = new Map();  // name → every project with that name
    const jobNameToId = new Map();
    const push = (m, k, id) => { if (!m.has(k)) m.set(k, []); m.get(k).push(id); };
    data.projects.forEach((p) => {
      const id = projId.get(p.key);
      if (p.job_number) push(jobToIds, String(p.job_number), id);
      push(nameToIds, p.name, id);
      jobNameToId.set(`${p.job_number || ''}|${p.name}`, id);
    });
    const counts = { scheduled, leave: 0, unavailability: 0, requirements: 0, resourcesDetailed: 0, projectsDetailed: 0, roles: 0, delays: 0, detailRowsUnmatched: 0, unmatchedProjects: [] };

    // Which project a detail-sheet row (Requirements, Projects, Project Rates, Rosters, Delays) belongs to.
    // Several projects can share a job number (TBA, XXXX, one job split into stages), so the match is on job
    // number AND name. If that fails — the number or name was changed on the schedule sheet but not here — a
    // fallback is accepted ONLY when it points at exactly one project (the name is unique, or the number is).
    // Otherwise the row is skipped and reported: never guess between projects that share a number or name.
    const resolveProject = (job, pname) => {
      const j = job == null ? '' : (typeof job === 'number' ? String(Math.round(job)) : String(job).trim());
      const n = pname == null ? '' : String(pname).trim();
      if (!j && !n) return null;
      const exact = jobNameToId.get(`${j}|${n}`);
      if (exact) return exact;
      const byName = n && nameToIds.get(n)?.length === 1 ? nameToIds.get(n)[0] : null;
      const byJob = j && jobToIds.get(j)?.length === 1 ? jobToIds.get(j)[0] : null;
      if (byName && byJob && byName !== byJob) { /* number and name point at two different projects */ }
      else if (byName || byJob) return byName || byJob;
      counts.detailRowsUnmatched++;
      const label = `${j ? j + ' · ' : ''}${n}`;
      if (!counts.unmatchedProjects.includes(label) && counts.unmatchedProjects.length < 10) counts.unmatchedProjects.push(label);
      return null;
    };

    if (extras.leave) {
      db.exec('DELETE FROM leave');
      const ins = db.prepare(`INSERT INTO leave(engineer_id, type, description, start_date, end_date, percent, approval_status, approver, comments) VALUES(?,?,?,?,?,?,?,?,?)`);
      for (const r of extras.leave) {
        const eid = ensureEng((rowGet(r, ['employee name', 'engineer', 'name', 'assigned to']) || '').toString().trim());
        const s = toISO(rowGet(r, ['start date', 'start']));
        const e = toISO(rowGet(r, ['end date', 'finish', 'end']));
        if (!eid || !s || !e) continue;
        ins.run(eid,
          rowGet(r, ['type of leave', 'type']) || 'Annual Leave',
          rowGet(r, ['leave description', 'description']) || null,
          s, e,
          pctVal(rowGet(r, ['allocation %', 'percent', '%'])),
          rowGet(r, ['approver approval', 'status']) || 'Approved',
          rowGet(r, ['approver']) || null,
          rowGet(r, ['comments', 'note']) || null);
        counts.leave++;
      }
    }
    if (extras.unavailability) {
      db.exec('DELETE FROM unavailability');
      const ins = db.prepare(`INSERT INTO unavailability(engineer_id, type, start_date, end_date, percent, note) VALUES(?,?,?,?,?,?)`);
      for (const r of extras.unavailability) {
        const eid = ensureEng((rowGet(r, ['employee name', 'engineer', 'name']) || '').toString().trim());
        const s = toISO(rowGet(r, ['start date', 'start']));
        const e = toISO(rowGet(r, ['end date', 'finish', 'end']));
        if (!eid || !s || !e) continue;
        ins.run(eid, rowGet(r, ['type']) || 'Sick', s, e, pctVal(rowGet(r, ['amount %', 'percent', '%'])), rowGet(r, ['note', 'comments']) || null);
        counts.unavailability++;
      }
    }
    if (extras.requirements) {
      db.exec('DELETE FROM requirements');
      const ins = db.prepare(`INSERT INTO requirements(project_id, role, required_fte, start_date, end_date, note, task) VALUES(?,?,?,?,?,?,?)`);
      for (const r of extras.requirements) {
        const job = rowGet(r, ['job number', 'job']);
        const pname = rowGet(r, ['project', 'project name']);
        const pid = resolveProject(job, pname);
        const s = toISO(rowGet(r, ['start date', 'start']));
        const e = toISO(rowGet(r, ['end date', 'finish', 'end']));
        if (!pid || !s || !e) continue;
        let role = rowGet(r, ['role']);
        if (role && String(role).trim().toLowerCase() === '(any)') role = null;
        ins.run(pid, role || null, Number(rowGet(r, ['required fte', 'fte'])) || 1, s, e, rowGet(r, ['note', 'comments']) || null, (rowGet(r, ['task']) || '').toString().trim() || null);
        counts.requirements++;
      }
    }

    if (extras.delays) {
      db.exec('DELETE FROM delays');
      const ins = db.prepare(`INSERT INTO delays(project_id, from_date, days, mode) VALUES(?,?,?,?)`);
      for (const d of extras.delays) {
        const job = rowGet(d, ['job number', 'job']);
        const pname = rowGet(d, ['project', 'project name']);
        const pid = resolveProject(job, pname);
        const from = toISO(rowGet(d, ['from date', 'from', 'date']));
        const days = Math.trunc(Number(rowGet(d, ['days'])) || 0);
        if (!pid || !from || !days) continue;
        const mode = (rowGet(d, ['mode']) || 'extend').toString().trim().toLowerCase() === 'split' ? 'split' : 'extend';
        ins.run(pid, from, days, mode);
        counts.delays++;
      }
    }

    // ---- full-detail sheets (Resources / Projects / Roles) — restore complete attributes ----
    if (details && extras.resources) {
      const upd = db.prepare(`UPDATE engineers SET email=?, role_title=?, department=?, capacity=?, is_external=?, active=?, work_days=?, color=?, cost_rate=? WHERE id=?`);
      const yes = (v) => /^(y|yes|true|1)$/i.test(String(v ?? '').trim());
      const reportsTo = []; // {eid, managerName} — resolved in a second pass once all ids exist
      for (const r of extras.resources) {
        const name = (rowGet(r, ['name', 'employee name', 'engineer']) || '').toString().trim();
        const eid = ensureEng(name);
        if (!eid) continue;
        const wdRaw = (rowGet(r, ['working days', 'work days', 'workdays']) || '').toString().trim();
        const wd = /^[1-7](\s*,\s*[1-7])*$/.test(wdRaw) ? wdRaw.replace(/\s+/g, '') : '1,2,3,4,5';
        const capRaw = rowGet(r, ['capacity', 'fte']);
        const costRaw = rowGet(r, ['cost rate ($/day)', 'cost rate', 'cost', 'cost/day']);
        upd.run(
          rowGet(r, ['email']) || null,
          rowGet(r, ['role / discipline', 'role', 'discipline', 'role / title', 'role title']) || null,
          (rowGet(r, ['department']) || 'Engineering').toString().trim() || 'Engineering',
          capRaw != null && Number.isFinite(Number(capRaw)) ? Number(capRaw) : 1.0,
          yes(rowGet(r, ['external', 'is external'])) ? 1 : 0,
          rowGet(r, ['active']) == null ? 1 : (yes(rowGet(r, ['active'])) ? 1 : 0),
          wd,
          rowGet(r, ['colour', 'color']) || null,
          costRaw != null && Number.isFinite(Number(costRaw)) ? Number(costRaw) : 0,
          eid,
        );
        const mgr = (rowGet(r, ['reports to', 'manager']) || '').toString().trim();
        if (mgr) reportsTo.push({ eid, managerName: mgr });
        counts.resourcesDetailed++;
      }
      // second pass: set reporting lines now that every resource has an id
      const setMgr = db.prepare('UPDATE engineers SET manager_id=? WHERE id=?');
      for (const { eid, managerName } of reportsTo) {
        const mid = engId.get(managerName);
        if (mid && mid !== eid) setMgr.run(mid, eid);
      }
    }
    if (details && extras.projectRates) {
      db.exec('DELETE FROM project_rates');
      const ins = db.prepare('INSERT OR REPLACE INTO project_rates(project_id, role, rate) VALUES(?,?,?)');
      for (const r of extras.projectRates) {
        const job = rowGet(r, ['job number', 'job']);
        const pname = rowGet(r, ['project', 'project name']);
        const pid = resolveProject(job, pname);
        if (!pid) continue;
        let role = (rowGet(r, ['role']) || '').toString().trim();
        if (role.toLowerCase() === '(default)') role = '';
        const rate = Number(rowGet(r, ['rate ($/day)', 'rate'])) || 0;
        if (rate > 0) { ins.run(pid, role, rate); counts.projectRates = (counts.projectRates || 0) + 1; }
      }
    }
    if (details && extras.rosters) {
      db.exec('DELETE FROM rosters'); // cascades roster_members
      const insR = db.prepare('INSERT INTO rosters(project_id, cycle_weeks, on_days, anchor_date) VALUES(?,?,?,?)');
      const rosterIdByProj = new Map();
      for (const r of extras.rosters) {
        const job = rowGet(r, ['job number', 'job']);
        const pname = rowGet(r, ['project', 'project name']);
        const pid = resolveProject(job, pname);
        const anchor = toISO(rowGet(r, ['anchor date', 'anchor']));
        const cycleWeeks = Math.max(1, Math.trunc(Number(rowGet(r, ['cycle weeks', 'cycle_weeks']))) || 0);
        let onDays = (rowGet(r, ['on days', 'on_days']) || '').toString().replace(/[^01]/g, '');
        if (!pid || !anchor || !onDays.includes('1') || rosterIdByProj.has(pid)) continue;
        const need = cycleWeeks * 7;
        onDays = onDays.length < need ? onDays.padEnd(need, '0') : onDays.slice(0, need);
        const info = insR.run(pid, cycleWeeks, onDays, anchor);
        rosterIdByProj.set(pid, info.lastInsertRowid);
        counts.rosters = (counts.rosters || 0) + 1;
      }
      if (extras.rosterMembers) {
        const insM = db.prepare('INSERT OR IGNORE INTO roster_members(roster_id, engineer_id, offset_weeks, start_date, end_date, percent, role) VALUES(?,?,?,?,?,?,?)');
        for (const m of extras.rosterMembers) {
          const job = rowGet(m, ['job number', 'job']);
          const pname = rowGet(m, ['project', 'project name']);
          const pid = resolveProject(job, pname);
          const rid = pid && rosterIdByProj.get(pid);
          const eid = ensureEng((rowGet(m, ['resource', 'name', 'employee name', 'engineer']) || '').toString().trim());
          if (!rid || !eid) continue;
          insM.run(rid, eid, Math.trunc(Number(rowGet(m, ['offset weeks', 'offset_weeks', 'offset']))) || 0,
            toISO(rowGet(m, ['from', 'start date', 'start'])), toISO(rowGet(m, ['to', 'end date', 'end'])),
            pctVal(rowGet(m, ['percent', '%', 'allocation %'])), rowGet(m, ['role']) || null);
          counts.rosterMembers = (counts.rosterMembers || 0) + 1;
        }
      }
    }
    // Planned role lines of the allocation grid (the old ones went with their projects above). Rows sharing a
    // project + Line number are one line; open lines carry a row per week, filled ones just name the person.
    if (extras.roleLines) {
      const insLine = db.prepare('INSERT INTO role_lines(project_id, role, engineer_id, task) VALUES(?,?,?,?)');
      const putWeek = db.prepare(`INSERT INTO role_line_weeks(line_id, week_start, percent) VALUES(?,?,?)
                                  ON CONFLICT(line_id, week_start) DO UPDATE SET percent = excluded.percent`);
      const lineIds = new Map(); // "project|line number" → new role_lines id
      counts.roleLines = 0;
      extras.roleLines.forEach((r, i) => {
        const pid = resolveProject(rowGet(r, ['job number', 'job']), rowGet(r, ['project', 'project name']));
        const role = (rowGet(r, ['role']) || '').toString().trim();
        if (!pid || !role) return;
        const lineNo = rowGet(r, ['line', 'line id', 'line number']);
        const key = `${pid}|${lineNo != null && lineNo !== '' ? lineNo : 'row' + i}`;
        let lid = lineIds.get(key);
        if (!lid) {
          const who = (rowGet(r, ['filled by', 'resource', 'assigned to']) || '').toString().trim();
          lid = insLine.run(pid, role, who ? ensureEng(resolveName(who)) : null, (rowGet(r, ['task']) || '').toString().trim() || null).lastInsertRowid;
          lineIds.set(key, lid);
          counts.roleLines++;
        }
        const wk = toISO(rowGet(r, ['week start', 'week', 'start date', 'start']));
        const pct = Math.round(Number(rowGet(r, ['percent (whole number)', 'percent', '%']))); // whole percent, e.g. 50
        if (wk && Number.isFinite(pct) && pct > 0) putWeek.run(lid, mondayOfISO(wk), Math.min(500, pct));
      });
    }
    if (details && extras.projects) {
      const upd = db.prepare(`UPDATE projects SET pm=?, site=?, category=?, status=?, hard_deadline=?, color=?, sort_order=?, brief=?, confidence=?, archived=? WHERE id=?`);
      for (const r of extras.projects) {
        const job = rowGet(r, ['job number', 'job']);
        const pname = rowGet(r, ['project name', 'project', 'name']);
        const pid = resolveProject(job, pname);
        if (!pid) continue;
        const so = rowGet(r, ['sort order', 'order']);
        upd.run(
          rowGet(r, ['pm']) || null,
          rowGet(r, ['site / client', 'site', 'client']) || null,
          rowGet(r, ['category']) || null,
          rowGet(r, ['status']) || null,
          toISO(rowGet(r, ['hard deadline', 'deadline'])) || null,
          rowGet(r, ['colour', 'color']) || null,
          so != null && Number.isFinite(Number(so)) ? Number(so) : 0,
          (rowGet(r, ['brief']) || '').toString().trim() || null,
          (() => { const c = rowGet(r, ['confidence %', 'confidence']); const n = Number(c); return c === null || c === '' || !Number.isFinite(n) ? 100 : Math.max(0, Math.min(100, Math.round(n))); })(),
          /^(yes|y|true|1|archived)$/i.test(String(rowGet(r, ['archived']) ?? '').trim()) ? 1 : 0, // blank / no such column (older exports) = not archived
          pid,
        );
        counts.projectsDetailed++;
      }
    }
    if (details && extras.roles) {
      db.exec('DELETE FROM roles');
      const ins = db.prepare('INSERT OR IGNORE INTO roles(name, sort_order, role_group) VALUES(?, ?, ?)');
      extras.roles.forEach((r, i) => {
        const name = (rowGet(r, ['role', 'name']) || '').toString().trim();
        if (!name) return;
        const ord = rowGet(r, ['order', 'sort order']);
        // no Group column (an older export): "Project …" roles are project resources, the rest engineering
        const group = (rowGet(r, ['group', 'role group', 'resource group']) || '').toString().trim() || (/project/i.test(name) ? 'Project' : 'Engineering');
        ins.run(name, ord != null && Number.isFinite(Number(ord)) ? Number(ord) : i, group);
        counts.roles++;
      });
    }

    // re-link logins to their resource now that every resource (and its email) is restored
    const byName = db.prepare('SELECT id FROM engineers WHERE name = ? COLLATE NOCASE');
    const byEmail = db.prepare('SELECT id FROM engineers WHERE email = ? COLLATE NOCASE');
    const relink = db.prepare('UPDATE users SET engineer_id = ? WHERE id = ?');
    counts.loginsRelinked = 0;
    counts.loginsUnlinked = 0; // the person they were linked to isn't in the imported file
    for (const l of linkedLogins) {
      const hit = byName.get(l.name) || (l.email ? byEmail.get(l.email) : null);
      if (hit) { relink.run(hit.id, l.user_id); counts.loginsRelinked++; } else counts.loginsUnlinked++;
    }
    return counts;
  });

  const counts = tx();
  return {
    engineers: engCount(),
    projects: data.projects.length,
    allocations: data.allocations.length,
    ...counts,
    unscheduled: data.allocations.length - counts.scheduled,
  };
}

function engCount() {
  return db.prepare('SELECT COUNT(*) c FROM engineers').get().c;
}

// CLI: node src/lib/import-xlsx.js [path]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] || path.resolve(__dirname, '../../seed-data/resourcing.xlsx');
  const result = importResourcing(file);
  console.log('Import complete:', JSON.stringify(result, null, 2));
}
