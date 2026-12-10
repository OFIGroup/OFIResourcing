import xlsx from 'xlsx';
import { db } from './db.js';
import { captureKeys, captureLog } from './history-transfer.js';

const MAIN_SHEET = 'OFI Engineering Resourcing';

// Excel serial date (days since 1899-12-30), timezone-independent.
function serial(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000) + 25569;
}

// Smartsheet Duration is in WORKING days (Mon–Fri), so count business days inclusive — otherwise
// it treats our calendar-day count as working days and pushes every finish date past the weekends.
function durationDays(start, end) {
  if (!start || !end) return null;
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  let cur = Date.UTC(ys, ms - 1, ds);
  const last = Date.UTC(ye, me - 1, de);
  let count = 0;
  while (cur <= last) {
    const dow = new Date(cur).getUTCDay(); // 0 = Sun, 6 = Sat
    if (dow !== 0 && dow !== 6) count++;
    cur += 86400000;
  }
  return `${Math.max(1, count)}d`;
}

/**
 * Build the workbook as a Buffer. Main sheet mirrors the original resourcing layout
 * (category rows → project header rows → allocation rows). Extra data goes on its own sheets.
 */
export function buildWorkbook() {
  const projects = db.prepare('SELECT * FROM projects ORDER BY category, sort_order, name').all();
  const allocs = db.prepare(`
    SELECT a.*, e.name AS engineer_name, e.email AS engineer_email FROM allocations a
    LEFT JOIN engineers e ON e.id = a.engineer_id
    ORDER BY a.start_date`).all();
  // Smartsheet's Contact List column resolves a pasted *bare email* to the person (and fills in their
  // name). It does NOT parse a "Name <email>" string on paste, so emit the email alone where we have one.
  const assignee = (name, email) => (email || name || null);
  const allocByProject = new Map();
  for (const a of allocs) {
    if (!allocByProject.has(a.project_id)) allocByProject.set(a.project_id, []);
    allocByProject.get(a.project_id).push(a);
  }

  // header matches the original sheet
  const rows = [[
    'Site', 'PM', 'Job Number', 'Hard Deadline', 'Task Name', 'Assigned To', '% allocation',
    'Start', 'Finish', 'Duration', '% Complete', 'Comments', 'Status', 'Predecessors',
  ]];
  const dateCells = []; // {r,c} to format as dates
  const pctCells = [];  // {r,c} to format as percent

  let currentCategory = null;
  for (const p of projects) {
    if ((p.category || '') !== (currentCategory || '')) {
      currentCategory = p.category || '';
      if (currentCategory) rows.push([null, null, null, null, currentCategory]);
    }
    // project header row
    rows.push([
      p.site || null, p.pm || null, p.job_number || null,
      p.hard_deadline ? serial(p.hard_deadline) : null, p.name,
    ]);
    if (p.hard_deadline) dateCells.push({ r: rows.length - 1, c: 3 });

    for (const a of allocByProject.get(p.id) || []) {
      const r = rows.length;
      rows.push([
        p.site || null, p.pm || null, p.job_number || null, null,
        a.task_name || a.role || null, assignee(a.engineer_name, a.engineer_email),
        a.percent != null ? a.percent / 100 : null,
        a.start_date ? serial(a.start_date) : null,
        a.end_date ? serial(a.end_date) : null,
        durationDays(a.start_date, a.end_date),
        a.percent_complete ? a.percent_complete / 100 : null,
        a.comments || null, a.status || null, a.predecessors || null,
      ]);
      pctCells.push({ r, c: 6 });
      if (a.percent_complete) pctCells.push({ r, c: 10 });
      if (a.start_date) dateCells.push({ r, c: 7 });
      if (a.end_date) dateCells.push({ r, c: 8 });
    }
  }

  const main = xlsx.utils.aoa_to_sheet(rows);
  for (const { r, c } of dateCells) {
    const ref = xlsx.utils.encode_cell({ r, c });
    if (main[ref]) { main[ref].t = 'n'; main[ref].z = 'dd/mm/yyyy'; }
  }
  for (const { r, c } of pctCells) {
    const ref = xlsx.utils.encode_cell({ r, c });
    if (main[ref]) { main[ref].t = 'n'; main[ref].z = '0%'; }
  }
  main['!cols'] = [{ wch: 10 }, { wch: 10 }, { wch: 11 }, { wch: 13 }, { wch: 42 }, { wch: 20 }, { wch: 11 }, { wch: 11 }, { wch: 11 }, { wch: 9 }, { wch: 11 }, { wch: 30 }, { wch: 14 }, { wch: 12 }];

  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, main, MAIN_SHEET);

  // ---- Leave sheet (matches the OFI Leave Register column layout) ----
  const leave = db.prepare(`SELECT l.*, e.name AS engineer_name, e.email AS engineer_email FROM leave l LEFT JOIN engineers e ON e.id = l.engineer_id ORDER BY l.start_date`).all();
  const leaveRows = [[
    'Leave Description', 'Type of Leave', 'Start Date', 'End Date', 'Active Leave Request', 'Employee Name',
    'Assigned To', 'Allocation %', '% Complete', 'Duration', 'Predecessors', 'Comments', 'Approver',
    'Remuneration', 'Created', 'Created By', 'Modified', 'Modified By', 'Approver approval', 'Payroll approval',
  ]];
  for (const l of leave) leaveRows.push([
    l.description || `${l.engineer_name || ''} - ${l.type || 'Leave'}`.trim(),
    l.type, serial(l.start_date), serial(l.end_date), 'Yes', l.engineer_name,
    l.engineer_email || null, (l.percent ?? 100) / 100, null, durationDays(l.start_date, l.end_date), null,
    l.comments || null, l.approver || null, null,
    l.created_at ? serial(l.created_at.slice(0, 10)) : null, null, null, null, l.approval_status || null, null,
  ]);
  appendSheet(wb, 'Leave', leaveRows, [2, 3, 14], [7, 8]);

  // ---- Unavailability (sick / ad-hoc time off) ----
  const un = db.prepare(`SELECT u.*, e.name AS engineer_name FROM unavailability u LEFT JOIN engineers e ON e.id = u.engineer_id ORDER BY u.start_date`).all();
  const unRows = [['Employee Name', 'Type', 'Start Date', 'End Date', 'Amount %', 'Note']];
  for (const u of un) unRows.push([u.engineer_name, u.type, serial(u.start_date), serial(u.end_date), (u.percent ?? 100) / 100, u.note]);
  appendSheet(wb, 'Unavailability', unRows, [2, 3], [4]);

  // ---- Requirements (per-role demand) ----
  const reqs = db.prepare(`SELECT r.*, p.job_number, p.name AS project_name FROM requirements r LEFT JOIN projects p ON p.id = r.project_id ORDER BY p.job_number, r.role, r.start_date`).all();
  const reqRows = [['Job Number', 'Project', 'Role', 'Required FTE', 'Start Date', 'End Date', 'Note', 'Task']];
  for (const r of reqs) reqRows.push([r.job_number, r.project_name, r.role || '(any)', r.required_fte, serial(r.start_date), serial(r.end_date), r.note, r.task || null]);
  appendSheet(wb, 'Requirements', reqRows, [4, 5], []);

  // ---- Resources (full per-person detail, for a complete backup/restore) ----
  const eng = db.prepare('SELECT * FROM engineers ORDER BY sort_order, name').all();
  const engName = new Map(eng.map((e) => [e.id, e.name]));
  const engRows = [['Name', 'Email', 'Role / Discipline', 'Department', 'Capacity', 'Working Days', 'External', 'Active', 'Colour', 'Cost Rate ($/day)', 'Reports To']];
  for (const e of eng) engRows.push([e.name, e.email, e.role_title, e.department || 'Engineering', e.capacity ?? 1, e.work_days || '1,2,3,4,5', e.is_external ? 'Yes' : 'No', e.active ? 'Yes' : 'No', e.color, e.cost_rate || 0, e.manager_id ? (engName.get(e.manager_id) || null) : null]);
  appendSheet(wb, 'Resources', engRows, [], []);

  // ---- Projects (full detail incl. colour/category/deadline) ----
  const projRows = [['Job Number', 'Project Name', 'PM', 'Site / Client', 'Category', 'Status', 'Hard Deadline', 'Colour', 'Sort Order', 'Brief', 'Confidence %', 'Archived', 'Grid Row Order', 'Demand Row Order']];
  for (const p of projects) projRows.push([p.job_number, p.name, p.pm, p.site, p.category, p.status, p.hard_deadline ? serial(p.hard_deadline) : null, p.color, p.sort_order, p.brief || null, p.confidence ?? 100, p.archived ? 'Yes' : null, p.grid_order || null, p.demand_order || null]);
  appendSheet(wb, 'Projects', projRows, [6], []);

  // ---- Roles (the managed list) ----
  const roles = db.prepare('SELECT * FROM roles ORDER BY sort_order, name').all();
  const roleRows = [['Role', 'Order', 'Group']];
  for (const r of roles) roleRows.push([r.name, r.sort_order, r.role_group || 'Engineering']);
  appendSheet(wb, 'Roles', roleRows, [], []);

  // ---- Project Rates (charge-out $/day per role; role blank = project default) ----
  const rateRows = [['Job Number', 'Project', 'Role', 'Rate ($/day)']];
  for (const r of db.prepare('SELECT pr.*, p.job_number, p.name AS project_name FROM project_rates pr LEFT JOIN projects p ON p.id = pr.project_id ORDER BY p.job_number, pr.role').all())
    rateRows.push([r.job_number, r.project_name, r.role || '(default)', r.rate]);
  appendSheet(wb, 'Project Rates', rateRows, [], []);

  // ---- Rosters (rotation pattern per project) + their members, so they survive a backup/restore ----
  const rosterRows = [['Job Number', 'Project', 'Cycle Weeks', 'On Days', 'Anchor Date']];
  for (const r of db.prepare('SELECT r.*, p.job_number, p.name AS project_name FROM rosters r LEFT JOIN projects p ON p.id=r.project_id ORDER BY p.job_number').all())
    rosterRows.push([r.job_number, r.project_name, r.cycle_weeks, r.on_days, serial(r.anchor_date)]);
  appendSheet(wb, 'Rosters', rosterRows, [4], []);

  const rmRows = [['Job Number', 'Project', 'Resource', 'Offset Weeks', 'From', 'To', 'Percent', 'Role']];
  for (const m of db.prepare(`SELECT m.*, e.name AS engineer_name, p.job_number, p.name AS project_name
                              FROM roster_members m LEFT JOIN rosters r ON r.id=m.roster_id
                              LEFT JOIN projects p ON p.id=r.project_id LEFT JOIN engineers e ON e.id=m.engineer_id
                              ORDER BY p.job_number, e.name`).all())
    rmRows.push([m.job_number, m.project_name, m.engineer_name, m.offset_weeks, serial(m.start_date), serial(m.end_date), (m.percent ?? 100) / 100, m.role]);
  appendSheet(wb, 'Roster Members', rmRows, [4, 5], [6]);

  // ---- Delays (recorded project delays/breaks, so they can still be resized/removed after a restore) ----
  const delays = db.prepare('SELECT d.*, p.job_number, p.name AS project_name FROM delays d LEFT JOIN projects p ON p.id = d.project_id ORDER BY d.project_id, d.from_date').all();
  const delayRows = [['Job Number', 'Project', 'From Date', 'Days', 'Mode']];
  for (const d of delays) delayRows.push([d.job_number, d.project_name, serial(d.from_date), d.days, d.mode]);
  appendSheet(wb, 'Delays', delayRows, [2], []);

  // ---- Role Lines (planned roles on the allocation grid: open ones carry weekly hours, filled ones name who) ----
  const lineRows = [['Job Number', 'Project', 'Line', 'Role', 'Filled By', 'Week Start', 'Percent (whole number)', 'Task']];
  const lineWeeks = db.prepare('SELECT * FROM role_line_weeks WHERE line_id = ? AND percent > 0 ORDER BY week_start');
  for (const l of db.prepare(`SELECT l.*, p.job_number, p.name AS project_name, e.name AS engineer_name
                              FROM role_lines l LEFT JOIN projects p ON p.id = l.project_id LEFT JOIN engineers e ON e.id = l.engineer_id
                              ORDER BY p.job_number, p.name, l.id`).all()) {
    const head = [l.job_number, l.project_name, l.id, l.role, l.engineer_name || null];
    const weeks = l.engineer_id ? [] : lineWeeks.all(l.id);
    if (!weeks.length) lineRows.push([...head, null, null, l.task || null]);
    for (const w of weeks) lineRows.push([...head, serial(w.week_start), w.percent, l.task || null]);
  }
  appendSheet(wb, 'Role Lines', lineRows, [5], []);

  // ---- Change history (who changed what), and the keys an import uses to re-attach it to the rebuilt rows ----
  const histRows = [['At (UTC)', 'Batch', 'User', 'User Name', 'What', 'Kind', 'Table', 'Row Key', 'Action', 'Project ID', 'Resource ID', 'Line ID', 'Before', 'After', 'Restored At']];
  for (const r of captureLog()) {
    histRows.push([r.at, r.batch, r.user, r.user_name, r.label, r.kind, r.tbl, String(r.row_key ?? ''), r.action, r.project_id, r.engineer_id, r.line_id, r.old, r.new, r.restored_at]);
  }
  appendSheet(wb, 'Change History', histRows, [], []);
  const keyRows = [['Table', 'ID', 'Signature']];
  for (const k of captureKeys()) keyRows.push([k.tbl, k.id, k.sig]);
  appendSheet(wb, 'History Keys', keyRows, [], []);

  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function appendSheet(wb, name, rows, dateCols, pctCols) {
  const ws = xlsx.utils.aoa_to_sheet(rows);
  for (let r = 1; r < rows.length; r++) {
    for (const c of dateCols) {
      const ref = xlsx.utils.encode_cell({ r, c });
      if (ws[ref] && ws[ref].v != null) { ws[ref].t = 'n'; ws[ref].z = 'dd/mm/yyyy'; }
    }
    for (const c of pctCols) {
      const ref = xlsx.utils.encode_cell({ r, c });
      if (ws[ref] && ws[ref].v != null) { ws[ref].t = 'n'; ws[ref].z = '0%'; }
    }
  }
  ws['!cols'] = rows[0].map(() => ({ wch: 18 }));
  xlsx.utils.book_append_sheet(wb, ws, name);
}
