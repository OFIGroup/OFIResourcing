import { addDays, fmtFull, startOfWeek, todayISO } from '../lib/dates';
import { compareProjects, Engineer, Project } from '../lib/api';

export type ZoomKey = 'day' | 'week' | 'month';
// days = the base window (what Prev/Next step by and what the Free/Full/Over badges summarise);
// maxDays = how far the timeline may grow to the right as it is scrolled.
export const ZOOMS: Record<ZoomKey, { px: number; days: number; maxDays: number; label: string }> = {
  day: { px: 34, days: 56, maxDays: 1096, label: 'Day' },      // up to ~3 years
  week: { px: 13, days: 168, maxDays: 1827, label: 'Week' },   // up to ~5 years
  month: { px: 5, days: 366, maxDays: 3653, label: 'Month' },  // up to ~10 years
};

interface Props {
  zoom: ZoomKey; setZoom: (z: ZoomKey) => void;
  rangeStart: string; setRangeStart: (s: string) => void; rangeDays: number;
  showWeekends: boolean; setShowWeekends: (b: boolean) => void;
  projects: Project[]; engineers: Engineer[];
  projectFilter: number | 'all'; setProjectFilter: (v: number | 'all') => void;
  engineerFilter: number | 'all'; setEngineerFilter: (v: number | 'all') => void;
  pms: string[]; pmFilter: string | 'all'; setPmFilter: (v: string | 'all') => void;
  departments: string[]; deptFilter: string | 'all'; setDeptFilter: (v: string | 'all') => void;
  roleOptions: string[]; roleFilter: string | 'all'; setRoleFilter: (v: string | 'all') => void;
  sortMode: 'name' | 'allocDesc' | 'allocAsc'; setSortMode: (v: 'name' | 'allocDesc' | 'allocAsc') => void;
  canEdit: boolean; isAdmin: boolean;
  onNewAllocation: () => void; onNewLeave: () => void; onNewUnavail: () => void;
}

export function Toolbar(p: Props) {
  const shift = (dir: number) => p.setRangeStart(addDays(p.rangeStart, dir * Math.round(p.rangeDays / 2)));
  return (
    <div className="toolbar">
      <button className="btn" onClick={() => shift(-1)}>‹ Prev</button>
      <button className="btn" onClick={() => p.setRangeStart(startOfWeek(addDays(todayISO(), -7)))}>Today</button>
      <button className="btn" onClick={() => shift(1)}>Next ›</button>
      <span className="hint" style={{ minWidth: 130 }}>{fmtFull(p.rangeStart)} →</span>

      <div className="btn-group">
        {(Object.keys(ZOOMS) as ZoomKey[]).map((z) => (
          <button key={z} className={p.zoom === z ? 'active' : ''} onClick={() => p.setZoom(z)}>{ZOOMS[z].label}</button>
        ))}
      </div>

      <select value={p.projectFilter} onChange={(e) => p.setProjectFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
        <option value="all">All projects</option>
        {p.projects.slice().sort(compareProjects).map((pr) => (
          <option key={pr.id} value={pr.id}>{pr.job_number ? `${pr.job_number} · ` : ''}{pr.name}</option>
        ))}
      </select>

      <select value={p.pmFilter} onChange={(e) => p.setPmFilter(e.target.value)} title="Filter projects by manager">
        <option value="all">All PMs</option>
        {p.pms.map((pm) => <option key={pm} value={pm}>{pm}</option>)}
      </select>

      <select value={p.deptFilter} onChange={(e) => p.setDeptFilter(e.target.value)} title="Filter resources by department">
        <option value="all">All departments</option>
        {p.departments.map((d) => <option key={d} value={d}>{d}</option>)}
      </select>

      <select value={p.roleFilter} onChange={(e) => p.setRoleFilter(e.target.value)} title="Filter resources by role / discipline">
        <option value="all">All roles</option>
        {p.roleOptions.map((r) => <option key={r} value={r}>{r}</option>)}
      </select>

      <select value={p.engineerFilter} onChange={(e) => p.setEngineerFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
        <option value="all">All resources</option>
        {p.engineers.filter((e) => e.active).sort((a, b) => a.name.localeCompare(b.name)).map((e) => (
          <option key={e.id} value={e.id}>{e.name}</option>
        ))}
      </select>

      <select value={p.sortMode} onChange={(e) => p.setSortMode(e.target.value as 'name' | 'allocDesc' | 'allocAsc')} title="Sort resource rows">
        <option value="name">Sort: Name</option>
        <option value="allocDesc">Sort: Allocation ↓ (most first)</option>
        <option value="allocAsc">Sort: Allocation ↑ (least first)</option>
      </select>

      <label className="check">
        <input type="checkbox" checked={p.showWeekends} onChange={(e) => p.setShowWeekends(e.target.checked)} /> Weekends
      </label>

      <div className="spacer" />
      {p.canEdit && <button className="btn" onClick={p.onNewUnavail}>+ Time off</button>}
      {p.canEdit && <button className="btn" onClick={p.onNewLeave}>+ Leave</button>}
      {p.canEdit && <button className="btn primary" onClick={p.onNewAllocation}>+ Allocation</button>}
    </div>
  );
}
