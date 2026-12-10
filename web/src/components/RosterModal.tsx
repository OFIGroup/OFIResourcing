import { useEffect, useState } from 'react';
import { api, Project, Role, Roster, RosterMember } from '../lib/api';
import { confirmDialog } from './Dialogs';

interface Props {
  project: Project;
  roles: Role[];
  onClose: () => void;
  onApplied: () => void; // reload timeline after allocations change
  flash: (m: string, err?: boolean) => void;
}

// Monday of the week containing iso (local-safe, UTC math)
function mondayOf(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  const dow = new Date(t).getUTCDay() || 7; // Sun=7
  return new Date(t - (dow - 1) * 86400000).toISOString().slice(0, 10);
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_MASK = '111111111111110000000'; // 2 weeks on, 1 off, all 7 days

// resize a mask to weeks*7 (pad off / truncate)
function fitMask(mask: string, weeks: number): string {
  const need = weeks * 7;
  return mask.length < need ? mask.padEnd(need, '0') : mask.slice(0, need);
}

export function RosterModal({ project, roles, onClose, onApplied, flash }: Props) {
  const [roster, setRoster] = useState<Roster | null>(null);
  const [members, setMembers] = useState<RosterMember[]>([]);
  const [cycleWeeks, setCycleWeeks] = useState(3);
  const [onDays, setOnDays] = useState(DEFAULT_MASK);
  const [anchor, setAnchor] = useState(() => mondayOf(new Date().toISOString().slice(0, 10)));
  const [busy, setBusy] = useState(false);

  const load = () => api.getRoster(project.id).then((r) => {
    setRoster(r.roster); setMembers(r.members);
    if (r.roster) { setCycleWeeks(r.roster.cycle_weeks); setOnDays(fitMask(r.roster.on_days, r.roster.cycle_weeks)); setAnchor(r.roster.anchor_date); }
  }).catch(() => {});
  useEffect(() => { load(); }, [project.id]);

  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };

  const setWeeks = (n: number) => { const w = Math.max(1, Math.min(12, Math.trunc(n) || 1)); setCycleWeeks(w); setOnDays((m) => fitMask(m, w)); };
  const toggleDay = (idx: number) => setOnDays((m) => m.substring(0, idx) + (m[idx] === '1' ? '0' : '1') + m.substring(idx + 1));
  const onCount = onDays.split('').filter((c) => c === '1').length;

  async function savePattern() {
    await run(async () => {
      const r = await api.setRoster(project.id, { cycle_weeks: cycleWeeks, on_days: fitMask(onDays, cycleWeeks), anchor_date: mondayOf(anchor) });
      setRoster(r); flash('Roster pattern saved');
    });
  }
  async function populate() {
    await run(async () => {
      if (!roster) { await savePattern(); }
      const r = await api.populateRoster(project.id);
      setMembers(r.members); flash(r.added ? `Added ${r.added} resource${r.added === 1 ? '' : 's'} from allocations` : 'No new resources to add');
    });
  }
  async function apply() {
    await run(async () => {
      const r = await api.applyRoster(project.id);
      flash(`Roster applied — ${r.created} on-block${r.created === 1 ? '' : 's'} across ${r.members} resource${r.members === 1 ? '' : 's'}`);
      onApplied();
    });
  }
  const patchMember = (m: RosterMember, patch: Partial<RosterMember>) =>
    run(async () => { await api.updateRosterMember(project.id, m.id, patch); await load(); });

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" style={{ width: 760 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Roster — {project.job_number ? project.job_number + ' · ' : ''}{project.name}</h2>
        <div className="body">
          <div className="hint">
            Build the rotation cycle by ticking the working days (e.g. <b>2 weeks on / 1 week R&amp;R</b>). Add the people on the project,
            tweak each person's offset if their cycle should start later, then <b>Apply</b> — their allocation bars on this project become the on-day blocks and the off days are cleared.
          </div>

          <div className="roster-pattern">
            <div className="rp-controls">
              <label>Cycle length
                <input type="number" min={1} max={12} step={1} value={cycleWeeks} onChange={(e) => setWeeks(Number(e.target.value))} /> week(s)
              </label>
              <label>cycle starts week of
                <input type="date" value={anchor} onChange={(e) => setAnchor(e.target.value)} onBlur={(e) => setAnchor(mondayOf(e.target.value))} />
              </label>
              <span className="muted">{onCount} working day{onCount === 1 ? '' : 's'} / {cycleWeeks * 7}-day cycle</span>
            </div>
            <table className="roster-grid">
              <thead><tr><th /> {DAYS.map((d) => <th key={d}>{d}</th>)}</tr></thead>
              <tbody>
                {Array.from({ length: cycleWeeks }, (_, w) => (
                  <tr key={w}>
                    <th className="wk">Wk {w + 1}</th>
                    {DAYS.map((_, c) => {
                      const idx = w * 7 + c;
                      const on = onDays[idx] === '1';
                      return <td key={c}><button type="button" className={`day-cell ${on ? 'on' : ''}`} disabled={busy}
                        title={`${DAYS[c]} of week ${w + 1}`} onClick={() => toggleDay(idx)}>{on ? '●' : ''}</button></td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <button className="btn primary" disabled={busy || onCount === 0} onClick={savePattern}>Save pattern</button>
          </div>

          <div className="roster-members">
            <div className="rm-head">
              <span className="grow"><b>People on this roster</b> ({members.length})</span>
              <button className="btn ghost" disabled={busy} onClick={populate} title="Add everyone currently allocated to this project">＋ Add from allocations</button>
            </div>
            {members.length === 0 && <div className="muted" style={{ padding: '6px 2px' }}>No one yet — “Add from allocations”, or add people to the project first.</div>}
            {members.map((m) => (
              <div className="rm-row" key={m.id}>
                <span className="rm-name grow">{m.engineer_name}</span>
                <label className="rm-f" title="Shift this person's cycle by whole weeks">offset
                  <input type="number" step={1} defaultValue={m.offset_weeks} disabled={busy}
                    onBlur={(e) => { const v = Math.trunc(Number(e.target.value)) || 0; if (v !== m.offset_weeks) patchMember(m, { offset_weeks: v }); }} /> wk</label>
                <label className="rm-f">from<input type="date" defaultValue={m.start_date || ''} disabled={busy}
                  onBlur={(e) => { if (e.target.value && e.target.value !== m.start_date) patchMember(m, { start_date: e.target.value }); }} /></label>
                <label className="rm-f">to<input type="date" defaultValue={m.end_date || ''} disabled={busy}
                  onBlur={(e) => { if (e.target.value && e.target.value !== m.end_date) patchMember(m, { end_date: e.target.value }); }} /></label>
                <label className="rm-f">%<input type="number" min={0} step={5} defaultValue={m.percent} disabled={busy}
                  onBlur={(e) => { const v = Math.max(0, Math.trunc(Number(e.target.value)) || 0); if (v !== m.percent) patchMember(m, { percent: v }); }} /></label>
                <select className="rm-role" value={m.role || ''} disabled={busy} onChange={(e) => patchMember(m, { role: e.target.value || null })}>
                  <option value="">— role —</option>
                  {m.role && !roles.some((r) => r.name === m.role) && <option value={m.role}>{m.role}</option>}
                  {roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
                </select>
                <button className="btn ghost del" disabled={busy} title="Remove from roster"
                  onClick={() => run(async () => { await api.deleteRosterMember(project.id, m.id); await load(); })}>×</button>
              </div>
            ))}
          </div>
        </div>
        <div className="foot">
          {roster && <button className="btn left ghost del" disabled={busy}
            onClick={async () => { if (await confirmDialog('Clear the roster definition? Allocations already applied are left as they are.')) run(async () => { await api.deleteRoster(project.id); flash('Roster cleared'); onClose(); }); }}>Clear roster</button>}
          <button className="btn" onClick={onClose}>Close</button>
          <button className="btn primary" disabled={busy || !roster || members.length === 0} onClick={apply} title="Rewrite these people's allocations on this project into on-week blocks">Apply roster</button>
        </div>
      </div>
    </div>
  );
}
