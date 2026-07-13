import { useState } from 'react';
import { Project } from '../lib/api';

interface Props {
  value: Project;
  onClose: () => void;
  onSave: (id: number, patch: Partial<Project>) => Promise<void> | void;
}

export function ProjectModal({ value, onClose, onSave }: Props) {
  const [p, setP] = useState<Project>({ ...value });
  const set = (k: keyof Project, v: unknown) => setP((prev) => ({ ...prev, [k]: v }));
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await onSave(value.id, {
        job_number: p.job_number?.toString().trim() || null,
        name: p.name.trim(),
        pm: p.pm?.toString().trim() || null,
        site: p.site?.toString().trim() || null,
        category: p.category?.toString().trim() || null,
        status: p.status?.toString().trim() || null,
        hard_deadline: p.hard_deadline || null,
      });
      onClose();
    } finally { setBusy(false); }
  }

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Edit project</h2>
        <div className="body">
          <div className="row2">
            <div className="field">
              <label>Job number</label>
              <input type="text" value={p.job_number ?? ''} onChange={(e) => set('job_number', e.target.value)} placeholder="e.g. 6440 (was TBA)" />
            </div>
            <div className="field">
              <label>Category</label>
              <input type="text" value={p.category ?? ''} onChange={(e) => set('category', e.target.value)} placeholder="e.g. Current Projects" />
            </div>
          </div>
          <div className="field">
            <label>Project name / description</label>
            <input type="text" value={p.name ?? ''} onChange={(e) => set('name', e.target.value)} />
          </div>
          <div className="row2">
            <div className="field">
              <label>PM</label>
              <input type="text" value={p.pm ?? ''} onChange={(e) => set('pm', e.target.value)} />
            </div>
            <div className="field">
              <label>Client / Site</label>
              <input type="text" value={p.site ?? ''} onChange={(e) => set('site', e.target.value)} />
            </div>
          </div>
          <div className="row2">
            <div className="field">
              <label>Status</label>
              <input type="text" value={p.status ?? ''} onChange={(e) => set('status', e.target.value)} placeholder="e.g. ON HOLD" />
            </div>
            <div className="field">
              <label>Hard deadline</label>
              <input type="date" value={p.hard_deadline ?? ''} onChange={(e) => set('hard_deadline', e.target.value)} />
            </div>
          </div>
        </div>
        <div className="foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !p.name.trim()} onClick={save}>Save</button>
        </div>
      </div>
    </div>
  );
}
