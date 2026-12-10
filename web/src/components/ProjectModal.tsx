import { useEffect, useMemo, useState } from 'react';
import { api, isProspect, Manager, Project, ProjectRate, Role } from '../lib/api';
import { HistoryButton } from './History';
import { confirmDialog } from './Dialogs';

interface Props {
  value: Project;
  managers?: Manager[];
  roles?: Role[];
  categories?: string[]; // known project categories, for the dropdown
  canSeeRates?: boolean; // leadership + managers may view/set charge-out rates
  onClose: () => void;
  onSave: (id: number, patch: Partial<Project>) => Promise<void> | void;
}

export function ProjectModal({ value, managers = [], roles = [], categories = [], canSeeRates = false, onClose, onSave }: Props) {
  const [p, setP] = useState<Project>({ ...value });
  const set = (k: keyof Project, v: unknown) => setP((prev) => ({ ...prev, [k]: v }));
  const [busy, setBusy] = useState(false);

  // Category is a dropdown of the known categories (keeps them consistent), with an escape hatch to add a new one.
  const catOptions = useMemo(() => {
    const s = new Set(categories.filter(Boolean));
    if (p.category) s.add(p.category);
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [categories, p.category]);
  const [newCat, setNewCat] = useState(false);

  // charge-out rates ($/day): keyed by role name, plus '' for the project default
  const [rates, setRates] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!canSeeRates) return;
    api.projectRates(value.id).then((rs: ProjectRate[]) => {
      const m: Record<string, string> = {};
      for (const r of rs) m[r.role || ''] = String(r.rate);
      setRates(m);
    }).catch(() => {});
  }, [value.id, canSeeRates]);
  const setRate = (role: string, v: string) => setRates((prev) => ({ ...prev, [role]: v }));

  const archived = !!p.archived;
  async function toggleArchive() {
    const next = archived ? 0 : 1;
    if (!archived && !await confirmDialog(`Archive "${p.job_number ? p.job_number + ' · ' : ''}${p.name}"? It will be hidden from the timeline, grids and selectors (its allocations too), but kept and can be restored.`)) return;
    setBusy(true);
    try {
      await onSave(value.id, { archived: next });
      onClose();
    } finally { setBusy(false); }
  }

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
        manager_id: p.manager_id ?? null,
        brief: p.brief?.toString().trim() || null,
        confidence: Math.max(0, Math.min(100, Math.round(Number(p.confidence ?? 100)) || 0)),
      });
      if (canSeeRates) {
        const payload: ProjectRate[] = Object.entries(rates)
          .map(([role, v]) => ({ role, rate: Number(v) || 0 })).filter((r) => r.rate > 0);
        await api.setProjectRates(value.id, payload);
      }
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
              {newCat ? (
                <div style={{ display: 'flex', gap: 6 }}>
                  <input type="text" autoFocus value={p.category ?? ''} onChange={(e) => set('category', e.target.value)} placeholder="New category name" />
                  <button type="button" className="btn" title="Back to the list" onClick={() => { setNewCat(false); set('category', catOptions[0] ?? ''); }}>↩</button>
                </div>
              ) : (
                <select value={p.category ?? ''} onChange={(e) => { if (e.target.value === '__new__') { setNewCat(true); set('category', ''); } else set('category', e.target.value); }}>
                  <option value="">— none —</option>
                  {catOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                  <option value="__new__">＋ New category…</option>
                </select>
              )}
            </div>
          </div>
          {isProspect(p.category) && (
            <div className="field">
              <label>Confidence <span className="muted" style={{ fontWeight: 400 }}>— how likely this prospect is to go ahead</span></label>
              <div className="conf-row">
                <input type="range" min={0} max={100} step={5} value={p.confidence ?? 100} onChange={(e) => set('confidence', Number(e.target.value))} />
                <b className="conf-val">{p.confidence ?? 100}%</b>
              </div>
              <span className="muted" style={{ fontSize: 12 }}>
                Resources on this project are loaded at this percentage — e.g. a 100% allocation counts as {p.confidence ?? 100}% of their time.
              </span>
            </div>
          )}
          <div className="field">
            <label>Project name / description</label>
            <input type="text" value={p.name ?? ''} onChange={(e) => set('name', e.target.value)} />
          </div>
          <div className="field">
            <label>Brief <span className="muted" style={{ fontWeight: 400 }}>— short summary shown on the pipeline PDF</span></label>
            <textarea rows={3} value={p.brief ?? ''} onChange={(e) => set('brief', e.target.value)}
              placeholder="What the project involves — scope, client, key deliverables…" />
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
          <div className="field">
            <label>Project manager (login)</label>
            <select value={p.manager_id ?? ''} onChange={(e) => set('manager_id', e.target.value ? Number(e.target.value) : null)}>
              <option value="">— none —</option>
              {managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              {p.manager_id && !managers.some((m) => m.id === p.manager_id) && <option value={p.manager_id}>(current manager #{p.manager_id})</option>}
            </select>
            <span className="muted" style={{ fontSize: 12 }}>They'll see every resource assigned to this project, even outside their team.</span>
          </div>

          {canSeeRates && (
            <div className="field rates-field">
              <label>Charge-out rates ($/day)</label>
              <span className="muted" style={{ fontSize: 12, marginBottom: 4 }}>Set the billing rate per role. The default applies to any role without its own rate.</span>
              <div className="rate-grid">
                <div className="rate-row">
                  <span className="rate-role"><b>Default (any role)</b></span>
                  <input type="number" min="0" step="1" value={rates[''] ?? ''} placeholder="0"
                    onChange={(e) => setRate('', e.target.value)} />
                </div>
                {roles.map((r) => (
                  <div className="rate-row" key={r.id}>
                    <span className="rate-role">{r.name}</span>
                    <input type="number" min="0" step="1" value={rates[r.name] ?? ''} placeholder="—"
                      onChange={(e) => setRate(r.name, e.target.value)} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="foot">
          <HistoryButton scope={{ scope: 'project', id: value.id, deep: true }} title={`${value.job_number ? value.job_number + ' · ' : ''}${value.name}`} />
          <button className={`btn ${archived ? 'primary' : 'danger'}`} style={{ marginRight: 'auto' }} disabled={busy} onClick={toggleArchive}
            title={archived ? 'Restore this project to the active views' : 'Hide this project from the working views (reversible)'}>
            {archived ? 'Restore' : 'Archive'}
          </button>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !p.name.trim()} onClick={save}>Save</button>
        </div>
      </div>
    </div>
  );
}
