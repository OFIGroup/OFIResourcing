import { useEffect, useState } from 'react';
import { api, Role, UnlistedRole } from '../lib/api';
import { confirmDialog } from './Dialogs';

const BY_DISCIPLINE = '@discipline';
const ADD_TO_LIST = '@add';

// Clean-up tool for role names that are in use but not in the managed role list (mostly task names that came
// in with the imported schedule). For each one: re-tag it to a listed role, give each allocation its person's
// own discipline, or add the name to the list as a real role. Until fixed they don't match requirements and
// sit under "not in the role list" on the Pipeline Overview.
export function UnlistedRoles({ roles, flash, onChanged }: { roles: Role[]; flash: (m: string, err?: boolean) => void; onChanged: () => void }) {
  const [items, setItems] = useState<UnlistedRole[] | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  // the obvious fix, where there is one: everyone using the name shares a discipline that is in the list
  const suggestion = (u: UnlistedRole) => (u.disciplines.length === 1 && u.disciplines[0].listed && !u.requirements && !u.lines ? u.disciplines[0].role : '');
  const load = () => api.unlistedRoles()
    .then((list) => { setItems(list); setChoice((prev) => Object.fromEntries(list.map((u) => [u.name, prev[u.name] ?? suggestion(u)]))); })
    .catch((e) => flash((e as Error).message, true));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const label = (u: UnlistedRole) => (u.name ? u.name : '(no role)');
  async function applyOne(u: UnlistedRole, to: string) {
    if (to === ADD_TO_LIST) { await api.createRole(u.name); return `"${u.name}" added to the role list`; }
    const r = await api.retagRole(u.name, to);
    const done = r.allocations + r.requirements + r.lines;
    return `${label(u)}: re-tagged ${done}${r.skipped ? `, ${r.skipped} left (that person's discipline isn't in the list)` : ''}`;
  }
  async function run(list: UnlistedRole[]) {
    setBusy(true);
    try {
      const notes: string[] = [];
      for (const u of list) { const to = choice[u.name]; if (to) notes.push(await applyOne(u, to)); }
      flash(notes.length === 1 ? notes[0] : `Fixed ${notes.length} role names`);
      await load(); onChanged();
    } catch (e) { flash((e as Error).message, true); await load(); }
    finally { setBusy(false); }
  }

  if (!items) return <div className="muted" style={{ padding: 8 }}>Checking roles in use…</div>;
  if (!items.length) return <div className="ul-ok">✓ Every allocation, requirement and role line uses a role from the list.</div>;
  const chosen = items.filter((u) => choice[u.name]);

  return (
    <div className="ul">
      <div className="hint">
        These names are used as a role but aren’t in the role list, so they don’t match requirements and can’t be totalled by role.
        Pick what each should become. <b>Each person’s own discipline</b> re-tags every allocation to the discipline set on that person (where it is a listed role).
        The original task name on each bar is kept.
      </div>
      <div className="ul-list">
        {items.map((u) => (
          <div className={`ul-row${u.upcoming ? '' : ' past'}`} key={u.name || '(none)'}>
            <div className="ul-what">
              <b>{label(u)}</b>
              {!u.upcoming && <span className="ul-tag">past only</span>}
              <div className="muted ul-detail">
                {[u.allocations ? `${u.allocations} allocation${u.allocations === 1 ? '' : 's'}` : '', u.requirements ? `${u.requirements} requirement${u.requirements === 1 ? '' : 's'}` : '', u.lines ? `${u.lines} role line${u.lines === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}
                {' · '}{u.projects} project{u.projects === 1 ? '' : 's'}
                {u.people.length > 0 && <> · {u.people.slice(0, 4).join(', ')}{u.people.length > 4 ? ` +${u.people.length - 4}` : ''}</>}
              </div>
              {u.disciplines.length > 0 && (
                <div className="muted ul-detail">their discipline: {u.disciplines.map((d) => `${d.role}${d.listed ? '' : ' (not listed)'}`).join(', ')}</div>
              )}
            </div>
            <select value={choice[u.name] ?? ''} disabled={busy} onChange={(e) => setChoice((c) => ({ ...c, [u.name]: e.target.value }))}>
              <option value="">Leave as it is</option>
              {u.allocations > 0 && <option value={BY_DISCIPLINE}>Each person’s own discipline</option>}
              {u.name && <option value={ADD_TO_LIST}>＋ Add “{u.name}” to the role list</option>}
              <optgroup label="Change to">{roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}</optgroup>
            </select>
            <button className="btn" disabled={busy || !choice[u.name]} onClick={() => run([u])}>Apply</button>
          </div>
        ))}
      </div>
      <div className="ul-foot">
        <span className="muted">{items.length} name{items.length === 1 ? '' : 's'} not in the list · {chosen.length} with a fix chosen</span>
        <button className="btn primary" disabled={busy || !chosen.length}
          onClick={async () => { if (await confirmDialog(`Apply the chosen fix to ${chosen.length} role name${chosen.length === 1 ? '' : 's'}?\n\nThis re-tags the allocations, requirements and role lines using them. It can't be undone from here.`)) run(chosen); }}>
          Apply all {chosen.length} chosen
        </button>
      </div>
    </div>
  );
}
