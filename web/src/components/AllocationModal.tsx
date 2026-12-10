import { useState } from 'react';
import { Allocation, compareProjects, Engineer, Project, Role } from '../lib/api';
import { HistoryButton } from './History';

interface Props {
  value: Partial<Allocation>;
  engineers: Engineer[];
  projects: Project[];
  roles: Role[];
  canEdit: boolean;
  onClose: () => void;
  onSave: (a: Partial<Allocation>) => void;
  onDelete: (id: number) => void;
  onCreateResource?: (e: Partial<Engineer>) => Promise<Engineer>;
  onCreateProject?: (p: Partial<Project>) => Promise<Project>;
}

const NEW = '__new__';

export function AllocationModal({ value, engineers, projects, roles, canEdit, onClose, onSave, onDelete, onCreateResource, onCreateProject }: Props) {
  const [a, setA] = useState<Partial<Allocation>>({ ...value });
  const set = (k: keyof Allocation, v: unknown) => setA((p) => ({ ...p, [k]: v }));

  // items created inline this session, merged into the dropdowns so they're immediately pickable
  const [extraEng, setExtraEng] = useState<Engineer[]>([]);
  const [extraProj, setExtraProj] = useState<Project[]>([]);
  const [busy, setBusy] = useState(false);

  const [newRes, setNewRes] = useState<{ name: string; dept: string } | null>(null);
  const [newProj, setNewProj] = useState<{ job: string; name: string } | null>(null);

  const allEng = [...engineers, ...extraEng];
  const allProj = [...projects, ...extraProj];

  async function addResource() {
    if (!onCreateResource || !newRes?.name.trim()) return;
    setBusy(true);
    try {
      const created = await onCreateResource({ name: newRes.name.trim(), department: newRes.dept.trim() || 'Engineering' });
      setExtraEng((p) => [...p, created]); set('engineer_id', created.id); setNewRes(null);
    } finally { setBusy(false); }
  }
  async function addProject() {
    if (!onCreateProject || !newProj?.name.trim()) return;
    setBusy(true);
    try {
      const created = await onCreateProject({ job_number: newProj.job.trim() || undefined, name: newProj.name.trim() });
      setExtraProj((p) => [...p, created]); set('project_id', created.id); setNewProj(null);
    } finally { setBusy(false); }
  }

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{a.id ? 'Edit allocation' : 'New allocation'}</h2>
        <div className="body">
          <div className="field">
            <label>Resource</label>
            <select value={a.engineer_id ?? ''} disabled={!canEdit}
              onChange={(e) => { if (e.target.value === NEW) setNewRes({ name: '', dept: 'Engineering' }); else set('engineer_id', Number(e.target.value)); }}>
              <option value="" disabled>Select resource…</option>
              {allEng.filter((e) => e.active).sort((a, b) => a.name.localeCompare(b.name)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              {canEdit && onCreateResource && <option value={NEW}>＋ Add new resource…</option>}
            </select>
            {newRes && (
              <div className="inline-add">
                <input type="text" autoFocus placeholder="Resource name *" value={newRes.name} onChange={(e) => setNewRes({ ...newRes, name: e.target.value })} />
                <input type="text" placeholder="Department" value={newRes.dept} onChange={(e) => setNewRes({ ...newRes, dept: e.target.value })} style={{ width: 110 }} />
                <button className="btn primary" disabled={busy || !newRes.name.trim()} onClick={addResource}>Add</button>
                <button className="btn ghost" onClick={() => setNewRes(null)}>✕</button>
              </div>
            )}
          </div>
          <div className="field">
            <label>Project</label>
            <select value={a.project_id ?? ''} disabled={!canEdit}
              onChange={(e) => { if (e.target.value === NEW) setNewProj({ job: '', name: '' }); else set('project_id', Number(e.target.value)); }}>
              <option value="" disabled>Select project…</option>
              {allProj.slice().sort(compareProjects).map((pr) => <option key={pr.id} value={pr.id}>{pr.job_number ? pr.job_number + ' · ' : ''}{pr.name}</option>)}
              {canEdit && onCreateProject && <option value={NEW}>＋ Add new project…</option>}
            </select>
            {newProj && (
              <div className="inline-add">
                <input type="text" placeholder="Job #" value={newProj.job} onChange={(e) => setNewProj({ ...newProj, job: e.target.value })} style={{ width: 80 }} />
                <input type="text" autoFocus placeholder="Project name *" value={newProj.name} onChange={(e) => setNewProj({ ...newProj, name: e.target.value })} />
                <button className="btn primary" disabled={busy || !newProj.name.trim()} onClick={addProject}>Add</button>
                <button className="btn ghost" onClick={() => setNewProj(null)}>✕</button>
              </div>
            )}
          </div>
          <div className="row2">
            <div className="field">
              <label>Task</label>
              <input type="text" value={a.task_name ?? ''} disabled={!canEdit} onChange={(e) => set('task_name', e.target.value)} placeholder="e.g. MCC design" />
            </div>
            <div className="field">
              <label>Role <span className="hint">(matched to demand)</span></label>
              <select value={a.role ?? ''} disabled={!canEdit} onChange={(e) => set('role', e.target.value || null)}>
                <option value="">— no role —</option>
                {a.role && !roles.some((r) => r.name === a.role) && <option value={a.role}>{a.role} (unlisted)</option>}
                {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
              </select>
            </div>
          </div>
          <div className="row2">
            <div className="field">
              <label>Allocation %</label>
              <input type="number" min={0} max={500} value={a.percent ?? 100} disabled={!canEdit} onChange={(e) => set('percent', Number(e.target.value))} />
            </div>
            <div className="field">
              <label>% Complete</label>
              <input type="number" min={0} max={100} value={a.percent_complete ?? 0} disabled={!canEdit} onChange={(e) => set('percent_complete', Number(e.target.value))} />
            </div>
          </div>
          <div className="row2">
            <div className="field">
              <label>Start</label>
              <input type="date" value={a.start_date ?? ''} disabled={!canEdit} onChange={(e) => set('start_date', e.target.value)} />
            </div>
            <div className="field">
              <label>Finish</label>
              <input type="date" value={a.end_date ?? ''} disabled={!canEdit} onChange={(e) => set('end_date', e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label>Status / comments</label>
            <textarea rows={2} value={a.comments ?? ''} disabled={!canEdit} onChange={(e) => set('comments', e.target.value)} />
          </div>
          <span className="hint">Tip: drag a bar to move it, drag the edges to resize, or drag onto another resource to reassign.</span>
        </div>
        <div className="foot">
          {value.id && value.project_id && value.engineer_id && (
            <HistoryButton show={canEdit} scope={{ scope: 'allocation', project_id: value.project_id, engineer_id: value.engineer_id }} title="this person's time on the project" />
          )}
          {a.id && canEdit && <button className="btn left" style={{ color: 'var(--over)' }} onClick={() => onDelete(a.id!)}>Delete</button>}
          <button className="btn" onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</button>
          {canEdit && (
            <button className="btn primary" disabled={!a.engineer_id || !a.project_id} onClick={() => onSave(a)}>Save</button>
          )}
        </div>
      </div>
    </div>
  );
}
