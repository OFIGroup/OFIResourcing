import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, Allocation, Engineer, Leave, Project, Requirement, Role, Unavailability, setToken, User, getToken, canEditRole, ROLE_LABELS } from './lib/api';
import { addDays, startOfWeek, todayISO } from './lib/dates';
import { Login } from './components/Login';
import { Timeline } from './components/Timeline';
import { Toolbar, ZOOMS, ZoomKey } from './components/Toolbar';
import { AllocationModal } from './components/AllocationModal';
import { LeaveModal } from './components/LeaveModal';
import { ManageModal } from './components/ManageModal';
import { UnavailabilityModal } from './components/UnavailabilityModal';
import { Histogram } from './components/Histogram';
import { GridView } from './components/GridView';
import { PrintView } from './components/PrintView';
import { CostsView } from './components/CostsView';
import { ForecastReport } from './components/ForecastReport';
import { useDataChanged } from './components/History';
import { ProgramOverview } from './components/ProgramOverview';
import { PipelineReport } from './components/PipelineReport';

// App version — bump this on each release so users can see when it's been updated.
export const APP_VERSION = '2.8';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    if (!getToken()) { setAuthChecked(true); return; }
    api.me().then((r) => setUser(r.user)).catch(() => setToken(null)).finally(() => setAuthChecked(true));
  }, []);

  if (!authChecked) return null;
  if (!user) return <Login onLogin={setUser} />;
  return <Planner user={user} onLogout={() => { setToken(null); setUser(null); }} />;
}

function Planner({ user, onLogout }: { user: User; onLogout: () => void }) {
  const canEdit = canEditRole(user.role);
  const isAdmin = user.role === 'leadership';

  const [zoom, setZoom] = useState<ZoomKey>('day');
  const [rangeStart, setRangeStart] = useState(() => startOfWeek(addDays(todayISO(), -7)));
  const [showWeekends, setShowWeekends] = useState(false);
  const [projectFilter, setProjectFilter] = useState<number | 'all'>('all');
  // The project the Project demand and Allocation grid views are working on — shared, so picking one in
  // either view carries to the other. Follows the Timeline's project filter when that is set to a project.
  const [workProject, setWorkProject] = useState<number | null>(null);
  useEffect(() => { if (projectFilter !== 'all') setWorkProject(projectFilter); }, [projectFilter]);
  const [engineerFilter, setEngineerFilter] = useState<number | 'all'>('all');
  const [pmFilter, setPmFilter] = useState<string | 'all'>('all');
  const [deptFilter, setDeptFilter] = useState<string | 'all'>('all');
  const [roleFilter, setRoleFilter] = useState<string | 'all'>('all');
  const [sortMode, setSortMode] = useState<'name' | 'allocDesc' | 'allocAsc'>('name');

  const [view, setView] = useState<'timeline' | 'demand' | 'grid' | 'costs' | 'overview'>('timeline');
  const [engineers, setEngineers] = useState<Engineer[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [allocations, setAllocations] = useState<Allocation[]>([]);
  const [leave, setLeave] = useState<Leave[]>([]);
  const [unavail, setUnavail] = useState<Unavailability[]>([]);
  const [projReqs, setProjReqs] = useState<Requirement[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const [messages, setMessages] = useState<{ id: number; msg: string; time: string }[]>([]);
  const msgSeq = useRef(0);

  const [editAlloc, setEditAlloc] = useState<Partial<Allocation> | null>(null);
  const [editLeave, setEditLeave] = useState<Partial<Leave> | null>(null);
  const [editUnavail, setEditUnavail] = useState<Partial<Unavailability> | null>(null);
  const [manageOpen, setManageOpen] = useState(false);
  const [printOpen, setPrintOpen] = useState(false);
  const [forecastOpen, setForecastOpen] = useState(false);
  const [pipelineOpen, setPipelineOpen] = useState(false);

  const cfg = ZOOMS[zoom];
  // The timeline grows to the right as it is scrolled: `shownDays` is how many days it has grown to (kept across
  // zoom changes so the same dates stay reachable), never less than the zoom's base window nor more than its cap.
  const [shownDays, setShownDays] = useState(0);
  const viewDays = Math.min(cfg.maxDays, Math.max(cfg.days, shownDays));
  const extendTimeline = useCallback(() => setShownDays((d) => {
    const z = ZOOMS[zoom];
    return Math.min(z.maxDays, Math.max(z.days, d) + z.days);
  }), [zoom]);
  const rangeEnd = useMemo(() => addDays(rangeStart, viewDays), [rangeStart, viewDays]);

  // Errors go to a persistent messages panel (dismissed manually); success/info is a brief auto-fading toast.
  const flash = useCallback((msg: string, error = false) => {
    if (error) {
      const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages((m) => [{ id: ++msgSeq.current, msg, time }, ...m]);
    } else {
      setToast({ msg });
      setTimeout(() => setToast(null), 2600);
    }
  }, []);
  const dismissMessage = useCallback((id: number) => setMessages((m) => m.filter((x) => x.id !== id)), []);
  const clearMessages = useCallback(() => setMessages([]), []);

  const loadStatic = useCallback(() => {
    Promise.all([api.engineers(), api.projects(), api.roles()]).then(([e, p, r]) => { setEngineers(e); setProjects(p); setRoles(r); });
  }, []);

  const loadWindow = useCallback(() => {
    // fetch a generous buffer so bars partly outside the view still render
    const from = addDays(rangeStart, -90);
    const to = addDays(rangeEnd, 90);
    Promise.all([api.allocations(from, to), api.leave(from, to), api.unavailability(from, to)])
      .then(([a, l, u]) => { setAllocations(a); setLeave(l); setUnavail(u); });
  }, [rangeStart, rangeEnd]);
  useDataChanged(() => { loadStatic(); loadWindow(); }); // something was restored from the recycle bin

  useEffect(loadStatic, [loadStatic]);
  useEffect(loadWindow, [loadWindow]);

  // returning to the timeline should reflect anything changed on the demand page (e.g. filled roles)
  useEffect(() => { if (view === 'timeline') { loadStatic(); loadWindow(); } }, [view, loadStatic, loadWindow]);

  // requirements for the project currently filtered on the timeline (for under-resourced strip)
  useEffect(() => {
    if (projectFilter === 'all') { setProjReqs([]); return; }
    api.requirements(projectFilter).then(setProjReqs).catch(() => setProjReqs([]));
  }, [projectFilter]);

  // ---- undo stack (Ctrl+Z) ----
  const undoStack = useRef<{ label: string; undo: () => Promise<unknown> }[]>([]);
  const pushUndo = useCallback((label: string, undo: () => Promise<unknown>) => {
    undoStack.current.push({ label, undo });
    if (undoStack.current.length > 50) undoStack.current.shift();
  }, []);
  const performUndo = useCallback(async () => {
    const entry = undoStack.current.pop();
    if (!entry) { flash('Nothing to undo'); return; }
    try { await entry.undo(); loadStatic(); loadWindow(); flash(`Undone: ${entry.label}`); }
    catch (e) { flash(`Undo failed: ${(e as Error).message}`, true); loadWindow(); }
  }, [flash, loadStatic, loadWindow]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
        const el = document.activeElement as HTMLElement | null;
        const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
        if (typing) return; // let the field handle its own text undo
        e.preventDefault();
        performUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [performUndo]);

  const ALLOC_FIELDS: (keyof Allocation)[] = ['engineer_id', 'project_id', 'task_name', 'role', 'percent', 'start_date', 'end_date', 'percent_complete', 'status', 'comments'];
  const pick = <T,>(obj: T, keys: (keyof T)[]) => { const o: Partial<T> = {}; for (const k of keys) o[k] = obj[k]; return o; };

  const commitAllocation = useCallback(async (id: number, patch: Partial<Allocation>) => {
    const prev = allocations.find((a) => a.id === id);
    const inverse: Partial<Allocation> = {};
    if (prev) for (const k of Object.keys(patch) as (keyof Allocation)[]) (inverse as Record<string, unknown>)[k] = prev[k];
    setAllocations((p2) => p2.map((a) => (a.id === id ? { ...a, ...patch } : a))); // optimistic
    try {
      const updated = await api.updateAllocation(id, patch);
      setAllocations((p2) => p2.map((a) => (a.id === id ? updated : a)));
      if (prev) pushUndo('move allocation', () => api.updateAllocation(id, inverse));
    } catch (e) {
      flash((e as Error).message, true);
      loadWindow();
    }
  }, [allocations, flash, loadWindow, pushUndo]);

  // duplicate an allocation (Ctrl+drag) onto a new engineer/dates
  const duplicateAllocation = useCallback(async (src: Allocation, patch: Partial<Allocation>) => {
    try {
      const created = await api.createAllocation({ ...pick(src, ALLOC_FIELDS), ...patch });
      loadWindow();
      flash('Allocation duplicated');
      pushUndo('duplicate allocation', () => api.deleteAllocation(created.id));
    } catch (e) { flash((e as Error).message, true); }
  }, [flash, loadWindow, pushUndo]);

  const saveAllocation = useCallback(async (a: Partial<Allocation>) => {
    try {
      if (a.id) {
        const prev = allocations.find((x) => x.id === a.id);
        await api.updateAllocation(a.id, a);
        if (prev) pushUndo('edit allocation', () => api.updateAllocation(a.id!, pick(prev, ALLOC_FIELDS)));
      } else {
        const created = await api.createAllocation(a);
        pushUndo('add allocation', () => api.deleteAllocation(created.id));
      }
      setEditAlloc(null);
      loadWindow();
      flash('Saved');
    } catch (e) { flash((e as Error).message, true); }
  }, [allocations, flash, loadWindow, pushUndo]);

  const deleteAllocation = useCallback(async (id: number) => {
    const prev = allocations.find((a) => a.id === id);
    try {
      await api.deleteAllocation(id); setEditAlloc(null); loadWindow(); flash('Deleted');
      if (prev) pushUndo('delete allocation', () => api.createAllocation(pick(prev, ALLOC_FIELDS)));
    } catch (e) { flash((e as Error).message, true); }
  }, [allocations, flash, loadWindow, pushUndo]);

  const saveLeave = useCallback(async (l: Partial<Leave>) => {
    try {
      if (l.id) await api.updateLeave(l.id, l);
      else { const c = await api.createLeave(l); pushUndo('add leave', () => api.deleteLeave(c.id)); }
      setEditLeave(null);
      loadWindow();
      flash('Saved');
    } catch (e) { flash((e as Error).message, true); }
  }, [flash, loadWindow, pushUndo]);

  const deleteLeave = useCallback(async (id: number) => {
    const prev = leave.find((l) => l.id === id);
    try {
      await api.deleteLeave(id); setEditLeave(null); loadWindow(); flash('Deleted');
      if (prev) pushUndo('delete leave', () => api.createLeave(prev));
    } catch (e) { flash((e as Error).message, true); }
  }, [leave, flash, loadWindow, pushUndo]);

  const saveUnavail = useCallback(async (u: Partial<Unavailability>) => {
    try {
      if (u.id) await api.updateUnavailability(u.id, u);
      else { const c = await api.createUnavailability(u); pushUndo('add time off', () => api.deleteUnavailability(c.id)); }
      setEditUnavail(null);
      loadWindow();
      flash('Saved');
    } catch (e) { flash((e as Error).message, true); }
  }, [flash, loadWindow, pushUndo]);
  const deleteUnavail = useCallback(async (id: number) => {
    const prev = unavail.find((u) => u.id === id);
    try {
      await api.deleteUnavailability(id); setEditUnavail(null); loadWindow(); flash('Deleted');
      if (prev) pushUndo('delete time off', () => api.createUnavailability(prev));
    } catch (e) { flash((e as Error).message, true); }
  }, [unavail, flash, loadWindow, pushUndo]);

  const addEngineer = useCallback(async (e: Partial<Engineer>) => {
    try { await api.createEngineer(e); loadStatic(); flash('Resource added'); }
    catch (e2) { flash((e2 as Error).message, true); throw e2; }
  }, [flash, loadStatic]);
  const removeEngineer = useCallback(async (id: number) => {
    try { await api.deleteEngineer(id); loadStatic(); loadWindow(); flash('Resource removed'); }
    catch (e) { flash((e as Error).message, true); throw e; }
  }, [flash, loadStatic, loadWindow]);
  const updateEngineerFields = useCallback(async (id: number, patch: Partial<Engineer>) => {
    setEngineers((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e))); // optimistic
    try { await api.updateEngineer(id, patch); }
    catch (e) { flash((e as Error).message, true); loadStatic(); }
  }, [flash, loadStatic]);
  const addProject = useCallback(async (pr: Partial<Project>) => {
    try { await api.createProject(pr); loadStatic(); flash('Project added'); }
    catch (e) { flash((e as Error).message, true); throw e; }
  }, [flash, loadStatic]);
  const removeProject = useCallback(async (id: number) => {
    try { await api.deleteProject(id); loadStatic(); loadWindow(); flash('Project removed'); }
    catch (e) { flash((e as Error).message, true); throw e; }
  }, [flash, loadStatic, loadWindow]);
  // inline create from the allocation dialog: create, refresh lists, and return the new record
  const createResourceInline = useCallback(async (e: Partial<Engineer>) => {
    const created = await api.createEngineer(e); loadStatic(); flash('Resource added'); return created;
  }, [loadStatic, flash]);
  const createProjectInline = useCallback(async (pr: Partial<Project>) => {
    const created = await api.createProject(pr); loadStatic(); flash('Project added'); return created;
  }, [loadStatic, flash]);

  const updateProjectFields = useCallback(async (id: number, patch: Partial<Project>) => {
    setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p))); // optimistic
    try { await api.updateProject(id, patch); loadWindow(); flash('Project updated'); }
    catch (e) { flash((e as Error).message, true); loadStatic(); }
  }, [flash, loadStatic, loadWindow]);

  // archived projects are hidden from the working views (selectors, timeline, their allocations) but kept for restore
  const activeProjects = useMemo(() => projects.filter((p) => !p.archived), [projects]);
  // ignore a remembered project that has since been archived or removed
  const workProjectId = workProject != null && activeProjects.some((p) => p.id === workProject) ? workProject : null;
  const archivedProjIds = useMemo(() => new Set(projects.filter((p) => p.archived).map((p) => p.id)), [projects]);
  const projectPm = useMemo(() => new Map(projects.map((p) => [p.id, p.pm || ''])), [projects]);
  const pms = useMemo(() => [...new Set(activeProjects.map((p) => p.pm).filter(Boolean) as string[])].sort(), [activeProjects]);
  // Managers see all resources, but the PM filter defaults to their own name (once, if they are a PM) so
  // they land on their own projects first — they can switch to 'All PMs' or another PM freely afterwards.
  const didDefaultPm = useRef(false);
  useEffect(() => {
    if (didDefaultPm.current || user.role !== 'manager' || !pms.length) return;
    if (pms.includes(user.name)) setPmFilter(user.name);
    didDefaultPm.current = true;
  }, [pms, user]);
  const departments = useMemo(() => [...new Set(engineers.map((e) => e.department || 'Engineering'))].sort(), [engineers]);
  // role/discipline options, ordered by the standard-role priority then alphabetically
  const resourceRoles = useMemo(() => {
    const present = new Set(engineers.map((e) => e.role_title).filter(Boolean) as string[]);
    const order = new Map(roles.map((r) => [r.name, r.sort_order]));
    return [...present].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b));
  }, [engineers, roles]);

  // allocations matching the project + PM filters (both AND together)
  const visibleAllocations = useMemo(() => allocations.filter((a) =>
    !archivedProjIds.has(a.project_id) &&
    (projectFilter === 'all' || a.project_id === projectFilter) &&
    (pmFilter === 'all' || projectPm.get(a.project_id) === pmFilter)
  ), [allocations, projectFilter, pmFilter, projectPm, archivedProjIds]);

  // utilisation/sparklines exclude archived-project allocations too
  const utilAllocations = useMemo(() => allocations.filter((a) => !archivedProjIds.has(a.project_id)), [allocations, archivedProjIds]);

  const visibleEngineers = useMemo(() => {
    let list = engineers.filter((e) => e.active);
    if (deptFilter !== 'all') list = list.filter((e) => (e.department || 'Engineering') === deptFilter);
    if (roleFilter !== 'all') list = list.filter((e) => (e.role_title || '') === roleFilter);
    if (engineerFilter !== 'all') list = list.filter((e) => e.id === engineerFilter);
    if (projectFilter !== 'all' || pmFilter !== 'all') {
      const ids = new Set(visibleAllocations.map((a) => a.engineer_id));
      list = list.filter((e) => ids.has(e.id));
    }
    return list;
  }, [engineers, deptFilter, roleFilter, engineerFilter, projectFilter, pmFilter, visibleAllocations]);

  return (
    <div className="app">
      <div className="topbar">
        <div className="brand">
          <img className="brand-logo" src="/ofi-logo.png" alt="OFi — Powering Innovation" />
          <span className="sub">Engineering Resourcing</span>
          <span className="app-version" title="App version">v{APP_VERSION}</span>
        </div>
        <div className="btn-group" style={{ marginLeft: 14 }}>
          <button className={view === 'timeline' ? 'active' : ''} onClick={() => setView('timeline')}>Resource Timeline</button>
          <button className={view === 'demand' ? 'active' : ''} onClick={() => setView('demand')}>Project demand</button>
          <button className={view === 'grid' ? 'active' : ''} onClick={() => setView('grid')}>Allocation grid</button>
          {canEdit && <button className={view === 'overview' ? 'active' : ''} onClick={() => setView('overview')} title="Pipeline of work — resourcing demand across all projects over time">Pipeline Overview</button>}
        </div>
        <div className="spacer" />
        {canEdit && <button className="btn" onClick={() => setManageOpen(true)} title="Manage people, projects, roles and users">Manage</button>}
        <button className="btn" onClick={() => setPrintOpen(true)}>Fortnight PDF</button>
        {canEdit && <button className="btn" onClick={() => setPipelineOpen(true)} title="Current & upcoming projects, with briefs — printable">Pipeline PDF</button>}
        <span className="muted">{user.name} · {ROLE_LABELS[user.role] ?? user.role}{!canEdit && ' (view only)'}</span>
        <button className="btn ghost" onClick={onLogout}>Sign out</button>
      </div>

      {view === 'overview' ? (
        <ProgramOverview engineers={engineers} projects={projects} roles={roles} canSeeRates={canEdit} onUpdateProject={updateProjectFields} onOpenDemand={(id) => { setProjectFilter(id); setWorkProject(id); setView('demand'); }} onDataChanged={() => loadWindow()} flash={flash} />
      ) : view === 'costs' ? (
        <CostsView from={rangeStart} to={rangeEnd} projects={projects} flash={flash} />
      ) : view === 'grid' ? (
        <GridView
          projects={activeProjects} engineers={engineers} roles={roles} canEdit={canEdit} flash={flash}
          initialProjectId={workProjectId}
          onSelectProject={setWorkProject}
          onChanged={() => loadWindow()}
        />
      ) : view === 'demand' ? (
        <Histogram
          projects={activeProjects} engineers={engineers} roles={roles} canEdit={canEdit} flash={flash}
          initialProjectId={workProjectId}
          onSelectProject={setWorkProject}
          onProjectChanged={() => { loadWindow(); if (projectFilter !== 'all') api.requirements(projectFilter).then(setProjReqs).catch(() => {}); }}
        />
      ) : (
        <>
          <Toolbar
            zoom={zoom} setZoom={setZoom}
            rangeStart={rangeStart} setRangeStart={setRangeStart} rangeDays={cfg.days}
            showWeekends={showWeekends} setShowWeekends={setShowWeekends}
            projects={activeProjects} engineers={engineers}
            projectFilter={projectFilter} setProjectFilter={setProjectFilter}
            engineerFilter={engineerFilter} setEngineerFilter={setEngineerFilter}
            pms={pms} pmFilter={pmFilter} setPmFilter={setPmFilter}
            departments={departments} deptFilter={deptFilter} setDeptFilter={setDeptFilter}
            roleOptions={resourceRoles} roleFilter={roleFilter} setRoleFilter={setRoleFilter}
            sortMode={sortMode} setSortMode={setSortMode}
            canEdit={canEdit}
            onNewAllocation={() => setEditAlloc({ percent: 100, start_date: rangeStart, end_date: addDays(rangeStart, 9), project_id: projectFilter === 'all' ? undefined : projectFilter })}
            onNewLeave={() => setEditLeave({ percent: 100, start_date: rangeStart, end_date: rangeStart, type: 'Annual Leave', approval_status: 'Approved' })}
            onNewUnavail={() => setEditUnavail({ percent: 100, start_date: todayISO(), end_date: todayISO(), type: 'Sick' })}
            isAdmin={isAdmin}
          />

          <Timeline
            engineers={visibleEngineers}
            allEngineers={engineers}
            allocations={visibleAllocations}
            utilAllocations={utilAllocations}
            leave={leave}
            unavailability={unavail}
            projects={activeProjects}
            requirements={projectFilter === 'all' ? [] : projReqs}
            filteredProject={projectFilter === 'all' ? null : (activeProjects.find((p) => p.id === projectFilter) || null)}
            roleFilter={roleFilter}
            sortMode={sortMode}
            rangeStart={rangeStart}
            rangeDays={viewDays}
            statDays={cfg.days}
            onExtend={extendTimeline}
            pxPerDay={cfg.px}
            showWeekends={showWeekends}
            canEdit={canEdit}
            onCommit={commitAllocation}
            onDuplicate={duplicateAllocation}
            onEditAllocation={(a) => setEditAlloc(a)}
            onEditLeave={(l) => setEditLeave(l)}
            onEditUnavail={(u) => setEditUnavail(u)}
            onNewAt={(engineerId, start, end) => setEditAlloc({ engineer_id: engineerId, percent: 100, start_date: start, end_date: end, project_id: projectFilter === 'all' ? undefined : projectFilter })}
          />
        </>
      )}

      {editAlloc && (
        <AllocationModal
          value={editAlloc} engineers={engineers} projects={activeProjects} roles={roles}
          canEdit={canEdit}
          onClose={() => setEditAlloc(null)} onSave={saveAllocation} onDelete={deleteAllocation}
          onCreateResource={createResourceInline} onCreateProject={createProjectInline}
        />
      )}
      {editLeave && (
        <LeaveModal
          value={editLeave} engineers={engineers} canEdit={canEdit}
          onClose={() => setEditLeave(null)} onSave={saveLeave} onDelete={deleteLeave}
        />
      )}
      {editUnavail && (
        <UnavailabilityModal
          value={editUnavail} engineers={engineers} canEdit={canEdit}
          onClose={() => setEditUnavail(null)} onSave={saveUnavail} onDelete={deleteUnavail}
        />
      )}
      {manageOpen && (
        <ManageModal
          engineers={engineers} projects={projects} roles={roles}
          isAdmin={isAdmin} canEdit={canEdit} currentEmail={user.email} flash={flash}
          onClose={() => setManageOpen(false)}
          onAddEngineer={addEngineer} onDeleteEngineer={removeEngineer}
          onUpdateEngineer={updateEngineerFields}
          onAddProject={addProject} onDeleteProject={removeProject} onUpdateProject={updateProjectFields}
          onReload={() => { loadStatic(); loadWindow(); }}
        />
      )}
      {printOpen && <PrintView engineers={engineers} projects={projects} onClose={() => setPrintOpen(false)} />}
      {forecastOpen && <ForecastReport projects={projects} onClose={() => setForecastOpen(false)} />}
      {pipelineOpen && <PipelineReport projects={projects} onClose={() => setPipelineOpen(false)} />}

      {messages.length > 0 && (
        <div className="msg-panel">
          <div className="msg-panel-head">
            <span>Messages ({messages.length})</span>
            {messages.length > 1 && <button className="msg-clear" onClick={clearMessages}>Clear all</button>}
          </div>
          {messages.map((m) => (
            <div className="msg error" key={m.id}>
              <div className="msg-body"><span className="msg-time">{m.time}</span> {m.msg}</div>
              <button className="msg-x" onClick={() => dismissMessage(m.id)} title="Dismiss" aria-label="Dismiss message">×</button>
            </div>
          ))}
        </div>
      )}
      {toast && <div className="toast">{toast.msg}</div>}
    </div>
  );
}
