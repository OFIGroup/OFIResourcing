import { useEffect, useMemo, useState } from 'react';
import { api, compareProjects, Engineer, Manager, Project, Role, ROLE_GROUPS, ROLE_HELP, ROLE_LABELS, Role4, roleGroupOf, User } from '../lib/api';
import { parseWorkDays } from '../lib/dates';
import { ProjectModal } from './ProjectModal';
import { RosterModal } from './RosterModal';
import { UnlistedRoles } from './UnlistedRoles';
import { HistoryButton, HistoryList, RecycleBin } from './History';
import { confirmDialog, promptDialog } from './Dialogs';

const ROLE4: Role4[] = ['leadership', 'manager', 'supervisor', 'employee'];

const DOW = [{ d: 1, l: 'M' }, { d: 2, l: 'T' }, { d: 3, l: 'W' }, { d: 4, l: 'T' }, { d: 5, l: 'F' }, { d: 6, l: 'S' }, { d: 7, l: 'S' }];

interface Props {
  engineers: Engineer[];
  projects: Project[];
  roles: Role[];
  isAdmin: boolean;
  canEdit: boolean;
  currentEmail: string;
  onClose: () => void;
  onAddEngineer: (e: Partial<Engineer>) => Promise<void>;
  onDeleteEngineer: (id: number) => Promise<void>;
  onUpdateEngineer: (id: number, patch: Partial<Engineer>) => Promise<void>;
  onAddProject: (p: Partial<Project>) => Promise<void>;
  onDeleteProject: (id: number) => Promise<void>;
  onUpdateProject: (id: number, patch: Partial<Project>) => Promise<void>;
  onReload: () => void;
  flash: (m: string, err?: boolean) => void;
}

export function ManageModal(p: Props) {
  const [tab, setTab] = useState<'engineers' | 'projects' | 'roles' | 'history' | 'users'>('engineers');
  const [newRole, setNewRole] = useState('');
  const [busy, setBusy] = useState(false);

  // users (admin only)
  const [users, setUsers] = useState<User[]>([]);
  const [uName, setUName] = useState('');
  const [uEmail, setUEmail] = useState('');
  const [uPass, setUPass] = useState('');
  const [uRole, setURole] = useState<Role4>('employee');
  const [uEngId, setUEngId] = useState<number | ''>('');
  const loadUsers = () => { if (p.isAdmin) api.users().then(setUsers).catch(() => {}); };
  useEffect(loadUsers, [p.isAdmin]);

  // candidate project managers, for assigning a project's manager (any editor can assign)
  const [managers, setManagers] = useState<Manager[]>([]);
  useEffect(() => { if (p.canEdit) api.managers().then(setManagers).catch(() => {}); }, [p.canEdit]);
  const [pManager, setPManager] = useState<number | ''>('');
  // distinct project categories (for the consistent category dropdowns), always offering the standard few
  const categories = useMemo(() => {
    const s = new Set<string>(['Current Projects', 'FUTURE PROSPECTS', 'OVERHEADS']);
    for (const pr of p.projects) if (pr.category) s.add(pr.category);
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [p.projects]);

  const [editProject, setEditProject] = useState<Project | null>(null);
  const [rosterProject, setRosterProject] = useState<Project | null>(null);
  const [mergeSource, setMergeSource] = useState<Project | null>(null);
  const [mergeTarget, setMergeTarget] = useState<number | ''>('');
  const [importDetails, setImportDetails] = useState(true);

  // new engineer form
  const [eName, setEName] = useState('');
  const [eEmail, setEEmail] = useState('');
  const [eRole, setERole] = useState('');
  const [eDept, setEDept] = useState('Engineering');
  const [eExt, setEExt] = useState(false);
  const departments = [...new Set(p.engineers.map((e) => e.department || 'Engineering').concat('Engineering'))].sort();

  // new project form
  const [pJob, setPJob] = useState('');
  const [pName, setPName] = useState('');
  const [pPm, setPPm] = useState('');
  const [pCat, setPCat] = useState('Current Projects');
  const [pNewCat, setPNewCat] = useState(false);
  const [pBrief, setPBrief] = useState('');

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  }

  return (
    <div className="modal-bg" onMouseDown={p.onClose}>
      <div className="modal" style={{ width: 860 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Manage</h2>
        <div className="body">
          <div className="btn-group" style={{ alignSelf: 'flex-start' }}>
            <button className={tab === 'engineers' ? 'active' : ''} onClick={() => setTab('engineers')}>Resources ({p.engineers.length})</button>
            <button className={tab === 'projects' ? 'active' : ''} onClick={() => setTab('projects')}>Projects ({p.projects.length})</button>
            <button className={tab === 'roles' ? 'active' : ''} onClick={() => setTab('roles')}>Roles ({p.roles.length})</button>
            <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')} title="Recent changes and the recycle bin">History</button>
            {p.isAdmin && <button className={tab === 'users' ? 'active' : ''} onClick={() => setTab('users')}>Users ({users.length})</button>}
          </div>

          {tab === 'engineers' && (
            <>
              <div className="hint">Toggle each person's working days. Non-working days don't count toward their capacity.</div>
              <div className="manage-list">
                {p.engineers.filter((e) => e.active).slice().sort((a, b) => a.name.localeCompare(b.name)).map((e) => {
                  const wd = parseWorkDays(e.work_days);
                  return (
                    <div className="manage-row" key={e.id}>
                      <span className="grow">
                        <span className="nm-line">{e.name}{e.is_external ? <span className="ext">EXT</span> : null}</span>
                        <span className="role-line">
                          <select className="role-edit" value={e.role_title || ''} disabled={busy}
                            onChange={(ev) => run(() => p.onUpdateEngineer(e.id, { role_title: ev.target.value || null }))}>
                            <option value="">— role / discipline —</option>
                            {e.role_title && !p.roles.some((r) => r.name === e.role_title) && <option value={e.role_title}>{e.role_title} (unlisted)</option>}
                            {p.roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
                          </select>
                          <input className="dept-edit" list="dept-list" defaultValue={e.department || 'Engineering'} title="Department" disabled={busy}
                            onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); }}
                            onBlur={(ev) => { const v = ev.target.value.trim() || 'Engineering'; if (v !== (e.department || 'Engineering')) run(() => p.onUpdateEngineer(e.id, { department: v })); }} />
                          <input className="email-edit" type="email" defaultValue={e.email || ''} placeholder="email (Smartsheet contact)" title="Email — used as the Smartsheet contact when exporting" disabled={busy}
                            onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); }}
                            onBlur={(ev) => { const v = ev.target.value.trim(); if (v !== (e.email || '')) run(() => p.onUpdateEngineer(e.id, { email: v || null })); }} />
                        </span>
                        {p.isAdmin && (
                          <span className="role-line cost-line">
                            <input className="rate-edit" type="number" min="0" step="1" defaultValue={e.cost_rate ?? ''} placeholder="cost $/day" title="Internal cost rate ($/day)" disabled={busy}
                              onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); }}
                              onBlur={(ev) => { const v = ev.target.value.trim() === '' ? 0 : Number(ev.target.value); if (v !== (e.cost_rate ?? 0)) run(() => p.onUpdateEngineer(e.id, { cost_rate: v })); }} />
                            <select className="mgr-edit" value={e.manager_id ?? ''} title="Reports to (drives who can see this person's cost rate)" disabled={busy}
                              onChange={(ev) => run(() => p.onUpdateEngineer(e.id, { manager_id: ev.target.value ? Number(ev.target.value) : null }))}>
                              <option value="">— reports to —</option>
                              {p.engineers.filter((m) => m.active && m.id !== e.id).slice().sort((a, b) => a.name.localeCompare(b.name)).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                            </select>
                          </span>
                        )}
                      </span>
                      <span className="wd-toggle">
                        {DOW.map(({ d, l }) => (
                          <button key={d} className={`wd ${wd.has(d) ? 'on' : ''}`} disabled={busy}
                            title={`Toggle ${['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][d]}`}
                            onClick={() => {
                              const next = new Set(wd); next.has(d) ? next.delete(d) : next.add(d);
                              run(() => p.onUpdateEngineer(e.id, { work_days: [...next].sort((x, y) => x - y).join(',') }));
                            }}>{l}</button>
                        ))}
                      </span>
                      <HistoryButton compact scope={{ scope: 'engineer', id: e.id, deep: true }} title={e.name} />
                      <button className="btn ghost" disabled={busy} title="Hide from views, keep the data — restorable below"
                        onClick={() => run(() => p.onUpdateEngineer(e.id, { active: 0 }))}>Archive</button>
                      <button className="btn ghost del" disabled={busy}
                        onClick={async () => { if (await confirmDialog(`Remove ${e.name}? This also deletes their allocations.`)) run(() => p.onDeleteEngineer(e.id)); }}>
                        Remove
                      </button>
                    </div>
                  );
                })}
              </div>
              {p.engineers.some((e) => !e.active) && (
                <details className="archived-block">
                  <summary>Archived resources ({p.engineers.filter((e) => !e.active).length})</summary>
                  {p.engineers.filter((e) => !e.active).slice().sort((a, b) => a.name.localeCompare(b.name)).map((e) => (
                    <div className="manage-row" key={e.id}>
                      <span className="grow">{e.name}{e.role_title ? <span className="muted"> · {e.role_title}</span> : null}</span>
                      <HistoryButton compact scope={{ scope: 'engineer', id: e.id, deep: true }} title={e.name} />
                      <button className="btn" disabled={busy} onClick={() => run(() => p.onUpdateEngineer(e.id, { active: 1 }))}>Restore</button>
                      <button className="btn ghost del" disabled={busy}
                        onClick={async () => { if (await confirmDialog(`Permanently remove ${e.name}? This deletes their allocations too.`)) run(() => p.onDeleteEngineer(e.id)); }}>×</button>
                    </div>
                  ))}
                </details>
              )}
              <div className="manage-add">
                <div className="row2">
                  <input type="text" placeholder="Name *" value={eName} onChange={(ev) => setEName(ev.target.value)} />
                  <input type="email" placeholder="Email" value={eEmail} onChange={(ev) => setEEmail(ev.target.value)} />
                </div>
                <div className="row2">
                  <select value={eRole} onChange={(ev) => setERole(ev.target.value)}>
                    <option value="">Role / discipline…</option>
                    {p.roles.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
                  </select>
                  <input list="dept-list" placeholder="Department" value={eDept} onChange={(ev) => setEDept(ev.target.value)} />
                </div>
                <label className="check"><input type="checkbox" checked={eExt} onChange={(ev) => setEExt(ev.target.checked)} /> External resource</label>
                <button className="btn primary" disabled={busy || !eName.trim()}
                  onClick={() => run(async () => {
                    await p.onAddEngineer({ name: eName.trim(), email: eEmail.trim() || undefined, role_title: eRole.trim() || undefined, department: eDept.trim() || 'Engineering', is_external: eExt ? 1 : 0 });
                    setEName(''); setEEmail(''); setERole(''); setEDept('Engineering'); setEExt(false);
                  })}>
                  Add resource
                </button>
                <datalist id="dept-list">{departments.map((d) => <option key={d} value={d} />)}</datalist>
              </div>
            </>
          )}

          {tab === 'projects' && (
            <>
              <div className="hint">Click Edit to change a project's number (e.g. TBA → real number), name, client or status.</div>
              <div className="manage-list">
                {p.projects.filter((pr) => !pr.archived).slice().sort(compareProjects).map((pr) => (
                  <div className="manage-row" key={pr.id}>
                    <span className="grow">{pr.job_number ? <b>{pr.job_number}</b> : <span className="muted">(no #)</span>} {pr.name}
                      {pr.category ? <span className="muted"> · {pr.category}</span> : null}</span>
                    <HistoryButton compact scope={{ scope: 'project', id: pr.id, deep: true }} title={`${pr.job_number ? pr.job_number + ' · ' : ''}${pr.name}`} />
                    <button className="btn ghost" onClick={() => setEditProject(pr)}>Edit</button>
                    {p.canEdit && <button className="btn ghost" onClick={() => setRosterProject(pr)} title="Set a work/R&R rotation for this project">Roster…</button>}
                    <button className="btn ghost" onClick={() => { setMergeSource(pr); setMergeTarget(''); }}>Merge…</button>
                    <button className="btn ghost" disabled={busy} title="Hide from views, keep the data — restorable below"
                      onClick={() => run(() => p.onUpdateProject(pr.id, { archived: 1 }))}>Archive</button>
                    <button className="btn ghost del" disabled={busy}
                      onClick={async () => { if (await confirmDialog(`Remove "${pr.name}"? This also deletes its allocations.`)) run(() => p.onDeleteProject(pr.id)); }}>
                      Remove
                    </button>
                  </div>
                ))}
              </div>
              {p.projects.some((pr) => pr.archived) && (
                <details className="archived-block">
                  <summary>Archived projects ({p.projects.filter((pr) => pr.archived).length})</summary>
                  {p.projects.filter((pr) => pr.archived).slice().sort(compareProjects).map((pr) => (
                    <div className="manage-row" key={pr.id}>
                      <span className="grow">{pr.job_number ? <b>{pr.job_number}</b> : <span className="muted">(no #)</span>} {pr.name}</span>
                      <HistoryButton compact scope={{ scope: 'project', id: pr.id, deep: true }} title={`${pr.job_number ? pr.job_number + ' · ' : ''}${pr.name}`} />
                      <button className="btn" disabled={busy} onClick={() => run(() => p.onUpdateProject(pr.id, { archived: 0 }))}>Restore</button>
                      <button className="btn ghost del" disabled={busy}
                        onClick={async () => { if (await confirmDialog(`Permanently remove "${pr.name}"? This deletes its allocations too.`)) run(() => p.onDeleteProject(pr.id)); }}>×</button>
                    </div>
                  ))}
                </details>
              )}
              <div className="manage-add">
                <div className="row2">
                  <input type="text" placeholder="Job number" value={pJob} onChange={(ev) => setPJob(ev.target.value)} />
                  <input type="text" placeholder="PM" value={pPm} onChange={(ev) => setPPm(ev.target.value)} />
                </div>
                <input type="text" placeholder="Project name *" value={pName} onChange={(ev) => setPName(ev.target.value)} />
                <div className="row2">
                  {pNewCat ? (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input type="text" autoFocus placeholder="New category name" value={pCat} onChange={(ev) => setPCat(ev.target.value)} />
                      <button type="button" className="btn" title="Back to the list" onClick={() => { setPNewCat(false); setPCat(categories[0] ?? ''); }}>↩</button>
                    </div>
                  ) : (
                    <select value={pCat} onChange={(ev) => { if (ev.target.value === '__new__') { setPNewCat(true); setPCat(''); } else setPCat(ev.target.value); }} title="Project category">
                      <option value="">Category…</option>
                      {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                      <option value="__new__">＋ New category…</option>
                    </select>
                  )}
                  <select value={pManager} onChange={(ev) => setPManager(ev.target.value ? Number(ev.target.value) : '')} title="The manager of this project — they'll see everyone assigned to it">
                    <option value="">Project manager (login)…</option>
                    {managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </div>
                <textarea rows={2} placeholder="Brief — short summary shown on the pipeline PDF (optional)" value={pBrief} onChange={(ev) => setPBrief(ev.target.value)} />
                <button className="btn primary" disabled={busy || !pName.trim()}
                  onClick={() => run(async () => {
                    await p.onAddProject({ job_number: pJob.trim() || undefined, name: pName.trim(), pm: pPm.trim() || undefined, category: pCat.trim() || undefined, manager_id: pManager || null, brief: pBrief.trim() || undefined });
                    setPJob(''); setPName(''); setPPm(''); setPManager(''); setPBrief(''); setPNewCat(false);
                  })}>
                  Add project
                </button>
              </div>
            </>
          )}

          {tab === 'roles' && (
            <>
              <div className="hint">The shared list of role types. Allocations and project requirements pick from this list so they match (e.g. a person tagged the same role the project asks for). Use ▲▼ to set their precedence — that's the order they appear in every role dropdown. Each role is an <b>Engineering</b> or a <b>Project</b> resource; the Pipeline Overview totals what is required by that group. Rename to a name that already exists, or use “Merge”, to combine duplicates like “Electrical Engineer” into “Engineer” — that re-tags every allocation &amp; requirement using it.</div>
              <div className="manage-list">
                {p.roles.length === 0 && <div className="muted" style={{ padding: '8px 2px' }}>No roles yet — add some below.</div>}
                {p.roles.map((role, i) => (
                  <div className="manage-row" key={role.id}>
                    <span className="ord-btns">
                      <button className="ord" disabled={busy || i === 0} title="Move up"
                        onClick={() => run(async () => { const ids = p.roles.map((r) => r.id); [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; await api.reorderRoles(ids); p.onReload(); })}>▲</button>
                      <button className="ord" disabled={busy || i === p.roles.length - 1} title="Move down"
                        onClick={() => run(async () => { const ids = p.roles.map((r) => r.id); [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; await api.reorderRoles(ids); p.onReload(); })}>▼</button>
                    </span>
                    <input className="grow" type="text" defaultValue={role.name} disabled={busy}
                      onBlur={(ev) => { const v = ev.target.value.trim(); if (v && v !== role.name) run(async () => { const r = await api.updateRole(role.id, v); p.onReload(); p.flash(r.merged ? `Merged into "${v}" (re-tagged ${r.allocations} allocation(s), ${r.requirements} requirement(s))` : `Renamed — updated ${r.allocations} allocation(s), ${r.requirements} requirement(s)`); }); }} />
                    <HistoryButton compact scope={{ scope: 'role', id: role.id }} title={`the ${role.name} role`} />
                    <select disabled={busy} value={roleGroupOf(role)} title="Resource group — the Pipeline Overview totals demand by it" style={{ width: 118 }}
                      onChange={(ev) => { const g = ev.target.value; run(async () => { await api.setRoleGroup(role.id, g); p.onReload(); p.flash(`${role.name} is now a ${g.toLowerCase()} resource`); }); }}>
                      {[...new Set([...ROLE_GROUPS, roleGroupOf(role)])].map((g) => <option key={g} value={g}>{g}</option>)}
                    </select>
                    <select disabled={busy} value="" title="Merge this role into another"
                      onChange={(ev) => { const into = Number(ev.target.value); if (into) run(async () => { const r = await api.mergeRole(role.id, into); p.onReload(); p.flash(`Merged — re-tagged ${r.allocations} allocation(s), ${r.requirements} requirement(s)`); }); }}>
                      <option value="">Merge into…</option>
                      {p.roles.filter((x) => x.id !== role.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </select>
                    <button className="btn ghost del" disabled={busy} title="Remove from the list"
                      onClick={async () => { if (await confirmDialog(`Remove role "${role.name}" from the list? (allocations keep their current label)`)) run(async () => { await api.deleteRole(role.id); p.onReload(); p.flash('Role removed'); }); }}>×</button>
                  </div>
                ))}
              </div>
              <div className="manage-add">
                <input type="text" placeholder="New role type (e.g. Engineer)" value={newRole} onChange={(ev) => setNewRole(ev.target.value)} />
                <button className="btn primary" disabled={busy || !newRole.trim()}
                  onClick={() => run(async () => { try { await api.createRole(newRole.trim()); setNewRole(''); p.onReload(); p.flash('Role added'); } catch (e) { p.flash((e as Error).message, true); } })}>
                  Add role
                </button>
              </div>
              <h3 className="ul-title">Roles in use that aren’t in this list</h3>
              <UnlistedRoles key={p.roles.map((r) => r.name).join('|')} roles={p.roles} flash={p.flash} onChanged={p.onReload} />
            </>
          )}

          {tab === 'history' && (
            <>
              <div className="hint">Every addition, change and deletion is recorded with who made it and when. Each item also has its own <b>🕘 History</b> button — in its dialog, on its row here, and on the Allocation grid and Project demand toolbars. History is kept for 30 days, and deleted items wait in the recycle bin for the same 30 days.</div>
              <h3 className="ul-title" style={{ marginTop: 6 }}>Recycle bin — deleted in the last 30 days</h3>
              <RecycleBin flash={p.flash} onRestored={p.onReload} />
              <h3 className="ul-title">Recent changes — last 30 days</h3>
              <HistoryList scope={{ scope: 'all' }} onRestored={p.onReload} />
            </>
          )}

          {tab === 'users' && p.isAdmin && (
            <>
              <div className="hint">Set each person's access level, link them to their resource record, and choose which team(s) they can see.
                Leadership sees everyone; managers &amp; supervisors see their team(s); everyone also sees anyone on a project they manage.</div>
              <div className="manage-list">
                {users.map((u) => (
                  <div className="manage-row user-row" key={u.id}>
                    <span className="grow">
                      <span className="nm-line">{u.name}{u.email === p.currentEmail ? <span className="muted"> (you)</span> : null}</span>
                      <span className="muted">{u.email}</span>
                      <span className="user-access">
                        <select className="link-edit" value={u.engineer_id ?? ''} disabled={busy} title="Link this login to their resource record (drives 'see my own')"
                          onChange={(ev) => run(async () => { await api.updateUser(u.id, { engineer_id: ev.target.value ? Number(ev.target.value) : null }); loadUsers(); p.flash('Linked resource updated'); })}>
                          <option value="">— link to resource —</option>
                          {p.engineers.filter((e) => e.active).slice().sort((a, b) => a.name.localeCompare(b.name)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                        </select>
                        {u.role !== 'leadership' && (
                          <details className="teams-pick">
                            <summary title="Extra teams this user can see (their own team is always included)">Teams{u.teams && u.teams.length ? ` (${u.teams.length})` : ''}</summary>
                            <div className="teams-box">
                              {departments.map((d) => {
                                const on = (u.teams || []).includes(d);
                                return (
                                  <label key={d} className="check">
                                    <input type="checkbox" checked={on} disabled={busy}
                                      onChange={() => { const next = on ? (u.teams || []).filter((t) => t !== d) : [...(u.teams || []), d]; run(async () => { await api.updateUser(u.id, { teams: next }); loadUsers(); }); }} /> {d}
                                  </label>
                                );
                              })}
                            </div>
                          </details>
                        )}
                      </span>
                    </span>
                    <select value={u.role} disabled={busy} title={ROLE_HELP[u.role as Role4]}
                      onChange={(ev) => run(async () => { await api.updateUser(u.id, { role: ev.target.value }); loadUsers(); p.flash('Access level updated'); })}>
                      {ROLE4.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                    </select>
                    <button className="btn ghost" disabled={busy}
                      onClick={async () => {
                        const np = await promptDialog(`New password for ${u.name}:`, { title: 'Reset password', inputType: 'password', confirmLabel: 'Change password' });
                        if (np) run(async () => { await api.updateUser(u.id, { password: np }); p.flash('Password changed'); });
                      }}>Reset password</button>
                    <button className="btn ghost del" disabled={busy || u.email === p.currentEmail}
                      title={u.email === p.currentEmail ? "You can't remove your own account" : 'Remove user'}
                      onClick={async () => { if (await confirmDialog(`Remove login for ${u.name}?`)) run(async () => { try { await api.deleteUser(u.id); loadUsers(); p.flash('User removed'); } catch (e) { p.flash((e as Error).message, true); } }); }}>×</button>
                  </div>
                ))}
              </div>
              <div className="manage-add">
                <div className="row2">
                  <input type="text" placeholder="Name *" value={uName} onChange={(e) => setUName(e.target.value)} />
                  <input type="email" placeholder="Email *" value={uEmail} onChange={(e) => setUEmail(e.target.value)} />
                </div>
                <div className="row2">
                  <input type="text" placeholder="Password *" value={uPass} onChange={(e) => setUPass(e.target.value)} />
                  <select value={uRole} onChange={(e) => setURole(e.target.value as Role4)} title={ROLE_HELP[uRole]}>
                    {ROLE4.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                  </select>
                </div>
                <div className="row2">
                  <select value={uEngId} onChange={(e) => setUEngId(e.target.value ? Number(e.target.value) : '')}>
                    <option value="">Link to resource (optional)…</option>
                    {p.engineers.filter((e) => e.active).slice().sort((a, b) => a.name.localeCompare(b.name)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </select>
                  <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>{ROLE_HELP[uRole]}</span>
                </div>
                <button className="btn primary" disabled={busy || !uName.trim() || !uEmail.trim() || !uPass.trim()}
                  onClick={() => run(async () => {
                    try {
                      await api.createUser({ name: uName.trim(), email: uEmail.trim(), password: uPass, role: uRole, engineer_id: uEngId || null });
                      setUName(''); setUEmail(''); setUPass(''); setURole('employee'); setUEngId(''); loadUsers(); p.flash('User added');
                    } catch (e) { p.flash((e as Error).message, true); }
                  })}>
                  Add user
                </button>
              </div>
            </>
          )}
        </div>
        <div className="foot">
          {p.isAdmin && (
            <button className="btn left" onClick={async () => {
              try {
                const blob = await api.exportWorkbook();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url; a.download = `OFI Resourcing ${new Date().toISOString().slice(0, 10)}.xlsx`;
                a.click(); URL.revokeObjectURL(url);
              } catch (e) { p.flash((e as Error).message, true); }
            }}>⤓ Export Excel</button>
          )}
          {p.isAdmin && (
            <label className="check" style={{ marginRight: 4 }} title="Also restore each resource's department/working-days/role, project colours, and the roles list from the file">
              <input type="checkbox" checked={importDetails} onChange={(e) => setImportDetails(e.target.checked)} /> incl. resource/project/role detail
            </label>
          )}
          {p.isAdmin && (
            <label className="btn" style={{ cursor: 'pointer' }}>
              ⤒ Import Excel
              <input type="file" accept=".xlsx" style={{ display: 'none' }}
                onChange={async (ev) => {
                  const f = ev.target.files?.[0]; ev.target.value = '';
                  if (!f) return;
                  if (!await confirmDialog('Import will REPLACE resources, projects and allocations (and any Leave / Unavailability / Requirements sheets in the file). Continue?')) return;
                  setBusy(true);
                  try {
                    const r = await api.importWorkbook(f, importDetails);
                    p.flash(`Imported ${r.allocations} allocations, ${r.requirements ?? 0} requirements, ${r.roles ?? 0} roles`);
                    // rows on the detail sheets whose project couldn't be identified are skipped, not guessed — say so, and keep it on screen
                    if (r.detailRowsUnmatched) p.flash(`Import: ${r.detailRowsUnmatched} row${r.detailRowsUnmatched === 1 ? '' : 's'} on the detail sheets (Requirements, Projects, Rates, Rosters, Delays) were skipped because the project couldn't be matched to the schedule sheet — the job number or name differs between sheets: ${(r.unmatchedProjects || []).join('; ')}`, true);
                    loadUsers(); p.onReload(); p.onClose();
                  }
                  catch (e) { p.flash((e as Error).message, true); }
                  finally { setBusy(false); }
                }} />
            </label>
          )}
          <button className="btn" onClick={p.onClose}>Done</button>
        </div>
      </div>

      {editProject && (
        <ProjectModal
          value={editProject}
          managers={managers}
          roles={p.roles}
          categories={categories}
          canSeeRates={p.canEdit}
          onClose={() => setEditProject(null)}
          onSave={(id, patch) => p.onUpdateProject(id, patch)}
        />
      )}

      {rosterProject && (
        <RosterModal
          project={rosterProject}
          roles={p.roles}
          flash={p.flash}
          onApplied={() => p.onReload()}
          onClose={() => setRosterProject(null)}
        />
      )}

      {mergeSource && (
        <div className="modal-bg" onMouseDown={() => setMergeSource(null)}>
          <div className="modal" style={{ width: 460 }} onMouseDown={(e) => e.stopPropagation()}>
            <h2>Merge project</h2>
            <div className="body">
              <div className="hint">All allocations and required-resource rows from the duplicate move to the project you keep, then the duplicate is deleted. Both projects' bars end up on one.</div>
              <div className="field">
                <label>Combine this duplicate</label>
                <div style={{ fontWeight: 600 }}>{mergeSource.job_number ? mergeSource.job_number + ' · ' : ''}{mergeSource.name}</div>
              </div>
              <div className="field">
                <label>…into (the project to keep)</label>
                <select value={mergeTarget} onChange={(e) => setMergeTarget(Number(e.target.value))}>
                  <option value="" disabled>Select project to keep…</option>
                  {p.projects.filter((x) => x.id !== mergeSource.id).slice().sort(compareProjects).map((x) => (
                    <option key={x.id} value={x.id}>{x.job_number ? x.job_number + ' · ' : ''}{x.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="foot">
              <button className="btn" onClick={() => setMergeSource(null)}>Cancel</button>
              <button className="btn primary" disabled={busy || !mergeTarget} onClick={() => run(async () => {
                try {
                  const r = await api.mergeProject(mergeSource.id, Number(mergeTarget));
                  setMergeSource(null); p.onReload();
                  p.flash(`Merged — moved ${r.allocations} allocation(s) and ${r.requirements} requirement(s)`);
                } catch (e) { p.flash((e as Error).message, true); }
              })}>Merge</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
