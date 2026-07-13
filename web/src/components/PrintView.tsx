import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, Allocation, Engineer, Leave, Project, Unavailability } from '../lib/api';
import { addDays, diffDays, eachDay, isWeekend, parseISO, todayISO } from '../lib/dates';
import { textWidth } from '../lib/measure';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAYS = 14;
const NAME_W = 150;
const DAY_W = 60;
const BAR_H = 18;
const LANE_GAP = 2;

export function PrintView({ engineers, projects, onClose }: { engineers: Engineer[]; projects: Project[]; onClose: () => void }) {
  const from = todayISO();
  const to = addDays(from, DAYS - 1);
  const days = useMemo(() => eachDay(from, to), [from, to]);

  const [allocations, setAllocations] = useState<Allocation[]>([]);
  const [leave, setLeave] = useState<Leave[]>([]);
  const [unavail, setUnavail] = useState<Unavailability[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    Promise.all([api.allocations(from, to), api.leave(from, to), api.unavailability(from, to)])
      .then(([a, l, u]) => { setAllocations(a); setLeave(l); setUnavail(u); })
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => { if (loaded) { const t = setTimeout(() => window.print(), 350); return () => clearTimeout(t); } }, [loaded]);

  const projName = (id: number) => projects.find((p) => p.id === id);
  const clampIdx = (iso: string) => Math.max(0, Math.min(DAYS, diffDays(from, iso)));

    // label width (px) so a long label that overruns the next bar drops it to a new line
  const labelText = (a: Allocation) => `${a.percent}% ${a.job_number || projName(a.project_id)?.job_number || ''}${(a.project_name || projName(a.project_id)?.name) ? ' · ' + (a.project_name || projName(a.project_id)?.name) : ''}`;
  const labelWidth = (a: Allocation) => textWidth(labelText(a), '700 9px "Helvetica Neue", Helvetica, Arial, sans-serif') + 8;

  const rows = useMemo(() => {
    return engineers.filter((e) => e.active).map((e) => {
      const list = allocations
        .filter((a) => a.engineer_id === e.id && a.start_date && a.end_date && a.start_date! <= to && a.end_date! >= from)
        .sort((a, b) => (a.start_date! < b.start_date! ? -1 : 1));
      // lane packing — by date span AND label width so long labels don't overlap the next bar
      const lanes: Allocation[][] = [];
      const laneRight: number[] = [];
      for (const a of list) {
        const leftPx = clampIdx(a.start_date!) * DAY_W;
        const occRight = Math.max(clampIdx(addDays(a.end_date!, 1)) * DAY_W, leftPx + labelWidth(a));
        let placed = false;
        for (let i = 0; i < lanes.length; i++) {
          if (laneRight[i] + 4 <= leftPx) { lanes[i].push(a); laneRight[i] = occRight; placed = true; break; }
        }
        if (!placed) { lanes.push([a]); laneRight.push(occRight); }
      }
      // exclude sick / personal entries — these aren't publicised on the team look-ahead
      const PRIVATE = /sick|personal/i;
      const offs = [...leave.filter((l) => l.approval_status !== 'Declined'), ...unavail]
        .filter((x) => x.engineer_id === e.id && x.start_date <= to && x.end_date >= from && !PRIVATE.test(x.type || ''));
      return { e, lanes, offs, hasContent: list.length > 0 || offs.length > 0 };
    }).filter((r) => r.hasContent);
  }, [engineers, allocations, leave, unavail, from, to]);

  const range = `${parseISO(from).getUTCDate()} ${MONTHS[parseISO(from).getUTCMonth()]} – ${parseISO(to).getUTCDate()} ${MONTHS[parseISO(to).getUTCMonth()]} ${parseISO(to).getUTCFullYear()}`;
  const gridW = NAME_W + DAYS * DAY_W;

  return createPortal(
    <div className="print-view">
      <div className="print-actions">
        <button className="btn primary" onClick={() => window.print()}>Print / Save as PDF</button>
        <button className="btn" onClick={onClose}>Close</button>
      </div>

      <div className="print-doc">
        <div className="print-head">
          <img src="/ofi-logo.png" alt="OFI" />
          <div>
            <h1>Upcoming Works — Next Fortnight</h1>
            <div className="print-range">{range}</div>
          </div>
        </div>

        <table className="pg" style={{ width: gridW }}>
          {/* thead repeats on every printed page */}
          <thead>
            <tr>
              <th className="pg-name pg-hcell">Resource</th>
              {days.map((d) => (
                <th key={d} className={`pg-hcell pg-daycell ${isWeekend(d) ? 'we' : ''}`} style={{ width: DAY_W }}>
                  <span className="dow">{DOW[parseISO(d).getUTCDay()]}</span>
                  <span>{parseISO(d).getUTCDate()}/{parseISO(d).getUTCMonth() + 1}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ e, lanes, offs }) => {
              const rowH = Math.max(1, lanes.length) * (BAR_H + LANE_GAP) + LANE_GAP;
              return (
                <tr key={e.id}>
                  <td className="pg-name">
                    <b>{e.name}</b>{e.role_title ? <div className="role">{e.role_title}</div> : null}
                  </td>
                  <td className="pg-lanes" colSpan={DAYS}>
                    <div className="pg-lanes-inner" style={{ height: rowH }}>
                      {/* weekend shading */}
                      {days.map((d, i) => isWeekend(d) ? <div key={d} className="pg-we" style={{ left: i * DAY_W, width: DAY_W }} /> : null)}
                      {/* allocation bars */}
                      {lanes.map((lane, li) => lane.map((a) => {
                        const l = clampIdx(a.start_date!) * DAY_W;
                        const w = clampIdx(addDays(a.end_date!, 1)) * DAY_W - l;
                        const job = a.job_number || projName(a.project_id)?.job_number;
                        const name = a.project_name || projName(a.project_id)?.name || '';
                        return (
                          <div key={a.id} className="pg-bar" style={{ left: l, width: Math.max(3, w), top: li * (BAR_H + LANE_GAP) + LANE_GAP, background: a.project_color || '#4e79a7' }}>
                            <span className="pct">{a.percent}%</span> {job ? job + ' · ' : ''}{name}
                          </div>
                        );
                      }))}
                      {/* leave / time off — drawn ON TOP of the bars, semi-transparent so bars show through */}
                      {offs.map((o, k) => {
                        const l = clampIdx(o.start_date) * DAY_W;
                        const w = (clampIdx(addDays(o.end_date, 1))) * DAY_W - l;
                        const pct = (o as { percent?: number }).percent ?? 100;
                        const partial = pct < 100;
                        return (
                          <div key={'o' + k} className="pg-off" style={{ left: l, width: Math.max(2, w), ...(partial ? { top: 'auto', bottom: 0, height: pct + '%' } : {}) }}>
                            <span>{o.type}{partial ? ` ${pct}%` : ''}</span>
                          </div>
                        );
                      })}
                    </div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={DAYS + 1} style={{ padding: 20, color: '#888' }}>No scheduled work or leave in this fortnight.</td></tr>}
          </tbody>
        </table>

        <div className="print-legend">
          <span><span className="sw off" /> Leave / time off (unavailable)</span>
          <span>Bars show % allocation and job number.</span>
          <span className="gen">Generated {from}</span>
        </div>
      </div>
    </div>,
    document.body
  );
}
