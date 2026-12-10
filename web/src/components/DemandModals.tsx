import { useState } from 'react';
import { Allocation, Engineer, Requirement, RoleLine } from '../lib/api';
import { addDays, fmtFull, startOfWeek } from '../lib/dates';
import { HistoryButton } from './History';

// Dialogs opened by clicking a bar on Project demand's "Required resources" board:
//   RequirementModal — a requirement bar
//   OpenRoleModal    — an unfilled role that was planned on the Allocation grid
//   PickItemModal    — when a bar stands for several allocations / open roles, choose which to open
// (a bar that is a person's allocation opens the ordinary AllocationModal)

/** role <select> options: the managed list, plus the current value when it isn't in it */
function RoleOptions({ roles, current }: { roles: string[]; current: string | null }) {
  return (
    <>
      {current && !roles.includes(current) && <option value={current}>{current} (unlisted)</option>}
      {roles.map((n) => <option key={n} value={n}>{n}</option>)}
    </>
  );
}

export function RequirementModal({ value, roles, canEdit, fromGrid = false, allocated, assignees, people, onAssign, onOpenAssignee, onClose, onSave, onDelete }: {
  value: Requirement; roles: string[]; canEdit: boolean;
  fromGrid?: boolean; // filled in from the allocation grid: no requirement is saved for it yet (Save records one)
  allocated: number;                                      // FTE currently assigned to it
  assignees: { id: number; name: string; fte: number }[]; // who fills it
  people: { id: number; name: string; note: string; match: boolean; free: number }[]; // who could, best match first
  onAssign: (engineerId: number, percent: number) => void;
  onOpenAssignee: (engineerId: number) => void;
  onClose: () => void; onSave: (patch: Partial<Requirement>) => void; onDelete: () => void;
}) {
  const [eng, setEng] = useState<number | ''>('');
  const [pct, setPct] = useState('100');
  const gap = allocated - value.required_fte;
  const status = gap < -0.05 ? 'under' : gap > 0.05 ? 'over' : 'met';
  const f2 = (v: number) => String(Math.round(v * 100) / 100); // small part-time figures (0.05) must not round away
  const statusText = status === 'under' ? `short ${f2(-gap)} FTE` : status === 'over' ? `${f2(gap)} FTE more than required` : `covered (${f2(allocated)} FTE)`;
  const pick = (id: number) => { setEng(id); const o = people.find((x) => x.id === id); if (o) setPct(String(Math.max(10, Math.min(100, o.free > 0 ? o.free : 100)))); };
  const matching = people.filter((x) => x.match), others = people.filter((x) => !x.match);
  const opt = (x: { id: number; name: string; note: string }) => <option key={x.id} value={x.id}>{x.name} — {x.note}</option>;
  const [role, setRole] = useState(value.role ?? '');
  const [fte, setFte] = useState(String(value.required_fte));
  const [start, setStart] = useState(value.start_date);
  const [end, setEnd] = useState(value.end_date);
  const [note, setNote] = useState(value.note ?? '');
  const [task, setTask] = useState(value.task ?? '');
  const n = Number(fte);
  const valid = !!start && !!end && start <= end && Number.isFinite(n) && n >= 0;
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Edit requirement</h2>
        <div className="body">
          <div className="row2">
            <div className="field">
              <label>Role</label>
              <select value={role} disabled={!canEdit} onChange={(e) => setRole(e.target.value)}>
                <option value="">Any role</option>
                <RoleOptions roles={roles} current={value.role} />
              </select>
            </div>
            <div className="field">
              <label>FTE required</label>
              <input type="number" min={0} step={0.1} value={fte} disabled={!canEdit} onChange={(e) => setFte(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label>Task <span className="hint">(what this role will be doing — e.g. Drawing reviews)</span></label>
            <input type="text" value={task} disabled={!canEdit} onChange={(e) => setTask(e.target.value)} placeholder="e.g. Electrical facility design" />
          </div>
          <div className="row2">
            <div className="field"><label>Start</label><input type="date" value={start} disabled={!canEdit} onChange={(e) => setStart(e.target.value)} /></div>
            <div className="field"><label>Finish</label><input type="date" value={end} disabled={!canEdit} onChange={(e) => setEnd(e.target.value)} /></div>
          </div>
          <div className="field">
            <label>Note</label>
            <textarea rows={2} value={note} disabled={!canEdit} onChange={(e) => setNote(e.target.value)} />
          </div>
          {start && end && start > end && <span className="hint" style={{ color: 'var(--over)' }}>Finish is before the start.</span>}
          <div className="field">
            <label>Assigned {fromGrid
              ? <span className="staff-gap met" style={{ marginLeft: 6 }}>on the allocation grid</span>
              : <span className={`staff-gap ${status}`} style={{ marginLeft: 6 }}>{statusText}</span>}</label>
            <div className="rqb-assignees" style={{ marginTop: 0 }}>
              {assignees.length === 0
                ? <span className="muted" style={{ fontSize: 12 }}>Nobody assigned yet</span>
                : assignees.map((a) => (
                  <button key={a.id} className="rqb-chip rqb-chipbtn" title={`${a.name} — ${fromGrid ? `allocated ${Math.round(a.fte * 100)}% in this role` : `${a.fte.toFixed(2)} FTE on this role over these dates`} · click to open their allocation`}
                    onClick={() => onOpenAssignee(a.id)}>{a.name} <b>{fromGrid ? `${Math.round(a.fte * 100)}%` : f2(a.fte)}</b></button>
                ))}
            </div>
          </div>
          {canEdit && (
            <div className="field">
              <label>Assign a resource <span className="hint">{fromGrid ? '(for the dates it was opened with)' : '(for the saved dates above)'}</span></label>
              <div className="rqb-pick" style={{ marginTop: 0 }}>
                <select value={eng} onChange={(e) => pick(Number(e.target.value))}>
                  <option value="" disabled>Pick a resource…</option>
                  {matching.length > 0 ? (
                    <>
                      <optgroup label={`${value.role} — matching role`}>{matching.map(opt)}</optgroup>
                      {others.length > 0 && <optgroup label="Other resources">{others.map(opt)}</optgroup>}
                    </>
                  ) : people.map(opt)}
                </select>
                <input type="number" min={0} max={100} step={5} value={pct} onChange={(e) => setPct(e.target.value)} title="Allocation %" />
                <button className="btn primary" disabled={!eng} onClick={() => { onAssign(Number(eng), Number(pct) || 0); setEng(''); setPct('100'); }}>Assign</button>
              </div>
            </div>
          )}
          {fromGrid
            ? <span className="hint">This comes from the Allocation grid — nothing was entered for it here. <b>Save</b> records it as a requirement; changing the role also changes it for the people assigned. To remove it, click an assigned name and delete that allocation.</span>
            : <span className="hint">An unfilled requirement also shows on the Allocation grid as an unassigned “from demand” row.</span>}
        </div>
        <div className="foot">
          {value.id > 0
            ? <HistoryButton show={canEdit} scope={{ scope: 'requirement', id: value.id }} title="this requirement" />
            // not saved as a requirement yet (it comes from the grid): the history of that role on the project
            : <HistoryButton show={canEdit} className="left" scope={{ scope: 'project_role', project_id: value.project_id, role: value.role ?? '' }} title={`${value.role || 'unspecified role'} on this project`} />}
          {canEdit && !fromGrid && <button className="btn left" style={{ color: 'var(--over)' }} onClick={onDelete}>Delete</button>}
          <button className="btn" onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</button>
          {canEdit && (
            <button className="btn primary" disabled={!valid}
              onClick={() => onSave({ role: role || null, required_fte: n, start_date: start, end_date: end, note: note.trim() || null, task: task.trim() || null })}>Save</button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface OpenRoleSave {
  role?: string;                                                        // changed role
  task?: string | null;                                                 // changed task
  cells?: { line_id: number; week_start: string; percent: number }[];   // changed hours
  assignTo?: number;                                                    // fill it with this resource
}

export function OpenRoleModal({ line, roles, people, canEdit, onClose, onSave, onDelete }: {
  line: RoleLine; roles: string[]; canEdit: boolean;
  people: { id: number; name: string; note: string; match: boolean }[]; // who could fill it, best match first
  onClose: () => void; onSave: (s: OpenRoleSave) => void; onDelete: () => void;
}) {
  const wks = Object.entries(line.weeks).filter(([, v]) => v > 0).map(([wk]) => wk).sort();
  const first = wks[0] ?? '', last = wks.length ? addDays(wks[wks.length - 1], 4) : '';
  const peak = Math.max(0, ...Object.values(line.weeks));
  // the same % in every week from first to last, with no gaps?
  const uniform = wks.length > 0 && wks.every((wk, i) => line.weeks[wk] === peak && (i === 0 || wk === addDays(wks[i - 1], 7)));
  const [role, setRole] = useState(line.role);
  const [task, setTask] = useState(line.task ?? '');
  const [start, setStart] = useState(first);
  const [end, setEnd] = useState(last);
  const [pct, setPct] = useState(String(peak || 100));
  const [assignTo, setAssignTo] = useState<number | ''>('');
  const p = Math.round(Number(pct));
  const hoursDirty = start !== first || end !== last || p !== peak;
  const rangeOk = !hoursDirty || (!!start && !!end && start <= end && Number.isFinite(p) && p >= 0 && p <= 500);

  function save() {
    const out: OpenRoleSave = {};
    if (role && role !== line.role) out.role = role;
    if (task.trim() !== (line.task ?? '')) out.task = task.trim() || null;
    if (hoursDirty) {
      // every week the range touches gets the %; weeks the line had outside it are cleared
      const keep = new Set<string>();
      if (p > 0) for (let wk = startOfWeek(start); wk <= end; wk = addDays(wk, 7)) keep.add(wk);
      out.cells = [
        ...Object.keys(line.weeks).filter((wk) => !keep.has(wk)).map((wk) => ({ line_id: line.id, week_start: wk, percent: 0 })),
        ...[...keep].map((wk) => ({ line_id: line.id, week_start: wk, percent: p })),
      ];
    }
    if (assignTo) out.assignTo = Number(assignTo);
    onSave(out);
  }
  const matching = people.filter((x) => x.match), others = people.filter((x) => !x.match);
  const opt = (x: { id: number; name: string; note: string }) => <option key={x.id} value={x.id}>{x.name} — {x.note}</option>;
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Edit open role</h2>
        <div className="body">
          <div className="field">
            <label>Role</label>
            <select value={role} disabled={!canEdit} onChange={(e) => setRole(e.target.value)}><RoleOptions roles={roles} current={line.role} /></select>
          </div>
          <div className="field">
            <label>Task <span className="hint">(what this role will be doing)</span></label>
            <input type="text" value={task} disabled={!canEdit} onChange={(e) => setTask(e.target.value)} placeholder="e.g. Drawing reviews" />
          </div>
          <div className="row2">
            <div className="field"><label>From</label><input type="date" value={start} disabled={!canEdit} onChange={(e) => setStart(e.target.value)} /></div>
            <div className="field"><label>To</label><input type="date" value={end} disabled={!canEdit} onChange={(e) => setEnd(e.target.value)} /></div>
          </div>
          <div className="field">
            <label>% of one person, each week</label>
            <input type="number" min={0} max={500} step={5} value={pct} disabled={!canEdit} onChange={(e) => setPct(e.target.value)} />
          </div>
          {!uniform && wks.length > 0 && (
            <span className="hint">
              Its hours currently vary week to week ({wks.length} week{wks.length === 1 ? '' : 's'}, up to {peak}%).
              {hoursDirty ? ' Saving sets every week in the range above to this %.' : ' Leave the dates and % as they are to keep them; the Allocation grid edits them week by week.'}
            </span>
          )}
          {hoursDirty && !rangeOk && <span className="hint" style={{ color: 'var(--over)' }}>Check the dates and % (0–500).</span>}
          <div className="field">
            <label>Assign to</label>
            <select value={assignTo} disabled={!canEdit} onChange={(e) => setAssignTo(e.target.value ? Number(e.target.value) : '')}>
              <option value="">— leave unfilled —</option>
              {matching.length > 0 ? (
                <>
                  <optgroup label={`${role} — matching role`}>{matching.map(opt)}</optgroup>
                  {others.length > 0 && <optgroup label="Other resources">{others.map(opt)}</optgroup>}
                </>
              ) : people.map(opt)}
            </select>
          </div>
          <span className="hint">Assigning gives the role’s hours to that person; they can be taken off again from the same row.</span>
        </div>
        <div className="foot">
          <HistoryButton show={canEdit} scope={{ scope: 'role_line', id: line.id }} title="this open role" />
          {canEdit && <button className="btn left" style={{ color: 'var(--over)' }} onClick={onDelete}>Delete</button>}
          <button className="btn" onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</button>
          {canEdit && <button className="btn primary" disabled={!rangeOk || !role} onClick={save}>Save</button>}
        </div>
      </div>
    </div>
  );
}

export function PickItemModal({ title, requirements = [], allocations, lines, engineers, onPickRequirement, onPickAllocation, onPickLine, onClose }: {
  title: string; requirements?: Requirement[]; allocations: Allocation[]; lines: RoleLine[]; engineers: Engineer[];
  onPickRequirement?: (r: Requirement) => void;
  onPickAllocation: (a: Allocation) => void; onPickLine: (l: RoleLine) => void; onClose: () => void;
}) {
  const name = (id: number) => engineers.find((e) => e.id === id)?.name ?? '—';
  const lineSpan = (l: RoleLine) => {
    const wks = Object.entries(l.weeks).filter(([, v]) => v > 0).map(([wk]) => wk).sort();
    return wks.length ? `${fmtFull(wks[0])} → ${fmtFull(addDays(wks[wks.length - 1], 4))}` : 'no hours';
  };
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        <div className="body">
          <span className="hint">This line is made up of more than one item — pick the one to open.</span>
          <div className="pick-list">
            {requirements.slice().sort((a, b) => (a.start_date < b.start_date ? -1 : 1)).map((r) => (
              <button key={'r' + r.id} className="pick-row" onClick={() => onPickRequirement?.(r)}>
                <b>Requirement</b>
                <span>{r.required_fte} FTE</span>
                <span className="muted">{fmtFull(r.start_date)} → {fmtFull(r.end_date)}{r.note ? ` · ${r.note}` : ''}</span>
              </button>
            ))}
            {allocations.slice().sort((a, b) => name(a.engineer_id).localeCompare(name(b.engineer_id)) || (a.start_date! < b.start_date! ? -1 : 1)).map((a) => (
              <button key={'a' + a.id} className="pick-row" onClick={() => onPickAllocation(a)}>
                <b>{name(a.engineer_id)}</b>
                <span>{a.percent}%{a.task_name && a.task_name !== a.role ? ` · ${a.task_name}` : ''}</span>
                <span className="muted">{fmtFull(a.start_date!)} → {fmtFull(a.end_date!)}</span>
              </button>
            ))}
            {lines.map((l) => (
              <button key={'l' + l.id} className="pick-row" onClick={() => onPickLine(l)}>
                <b className="pick-open">Unfilled {l.role}</b>
                <span>up to {Math.max(0, ...Object.values(l.weeks))}%</span>
                <span className="muted">{lineSpan(l)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
