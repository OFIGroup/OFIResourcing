import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, compareProjects, Forecast, ForecastRow, Project } from '../lib/api';
import { fmtFull, todayISO } from '../lib/dates';

const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'AUD', maximumFractionDigits: 0 });
const pct = (n: number | null) => (n === null ? '—' : `${n.toFixed(1)}%`);

// Whole-of-job forecast margin, printable to PDF. Each job shows its total charge-out / cost / margin
// and a per-person breakdown.
export function ForecastReport({ projects, onClose }: { projects: Project[]; onClose: () => void }) {
  const [data, setData] = useState<Forecast | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);

  useEffect(() => { api.forecast().then(setData).catch(() => {}).finally(() => setLoaded(true)); }, []);

  const order = useMemo(() => new Map(projects.slice().sort(compareProjects).map((p, i) => [p.id, i])), [projects]);
  const rows = useMemo(() => {
    const r = (data?.rows ?? []).filter((x) => includeArchived || !x.archived);
    return r.slice().sort((a, b) => (order.get(a.project_id) ?? 1e9) - (order.get(b.project_id) ?? 1e9));
  }, [data, order, includeArchived]);

  const totals = useMemo(() => rows.reduce((t, r) => ({
    revenue: t.revenue + r.revenue, cost: t.cost + r.cost, fteDays: t.fteDays + r.fteDays, costComplete: t.costComplete && r.costComplete,
  }), { revenue: 0, cost: 0, fteDays: 0, costComplete: true }), [rows]);
  const totMargin = totals.costComplete ? totals.revenue - totals.cost : null;

  const marginClass = (m: number | null) => (m === null ? '' : m < 0 ? 'neg' : 'pos');
  const costCell = (r: ForecastRow) => (r.costComplete ? money(r.cost) : 'partial');

  return createPortal(
    <div className="print-view">
      <div className="print-actions">
        <label className="check"><input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} /> include archived</label>
        <button className="btn primary" onClick={() => window.print()}>Print / Save as PDF</button>
        <button className="btn" onClick={onClose}>Close</button>
      </div>

      <div className="print-doc forecast-report">
        <div className="print-head">
          <img src="/ofi-logo.png" alt="OFI" />
          <div>
            <h1>Job Margin Forecast</h1>
            <div className="print-range">Whole-of-job forecast · charge-out, cost &amp; margin in $ · generated {fmtFull(todayISO())}</div>
          </div>
        </div>

        {!loaded ? <div className="muted" style={{ padding: 16 }}>Loading…</div> : (
          <>
            <table className="fc-summary">
              <thead><tr><th>Job</th><th>Period</th><th className="num">FTE-days</th><th className="num">Charge-out</th><th className="num">Cost</th><th className="num">Margin</th><th className="num">Margin %</th></tr></thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={7} className="muted" style={{ padding: 14 }}>No jobs with allocations to forecast.</td></tr>}
                {rows.map((r) => (
                  <tr key={r.project_id}>
                    <td>{r.job_number ? <b>{r.job_number}</b> : null} {r.name}{r.archived ? <span className="muted"> (archived)</span> : null}</td>
                    <td className="nowrap">{fmtFull(r.start)} – {fmtFull(r.end)}</td>
                    <td className="num">{r.fteDays.toFixed(1)}</td>
                    <td className="num">{money(r.revenue)}</td>
                    <td className="num">{costCell(r)}</td>
                    <td className={`num ${marginClass(r.margin)}`}>{r.margin === null ? '—' : money(r.margin)}</td>
                    <td className={`num ${marginClass(r.margin)}`}>{pct(r.marginPct)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>All jobs ({rows.length})</td>
                  <td className="num">{totals.fteDays.toFixed(1)}</td>
                  <td className="num">{money(totals.revenue)}</td>
                  <td className="num">{totals.costComplete ? money(totals.cost) : 'partial'}</td>
                  <td className={`num ${marginClass(totMargin)}`}>{totMargin === null ? '—' : money(totMargin)}</td>
                  <td className={`num ${marginClass(totMargin)}`}>{pct(totals.costComplete && totals.revenue > 0 ? (totMargin! / totals.revenue) * 100 : null)}</td>
                </tr>
              </tfoot>
            </table>

            <h2 className="fc-bkh">Breakdown by resource</h2>
            <table className="fc-people">
              <colgroup>
                <col style={{ width: '25%' }} /><col style={{ width: '21%' }} /><col style={{ width: '11%' }} />
                <col style={{ width: '13%' }} /><col style={{ width: '15%' }} /><col style={{ width: '15%' }} />
              </colgroup>
              <thead>
                <tr><th>Resource</th><th>Role</th><th className="num">FTE-days</th><th className="num">Charge $/day</th><th className="num">Charge-out</th><th className="num">Cost</th></tr>
              </thead>
              {rows.map((r) => (
                <tbody className="fc-job" key={r.project_id}>
                  <tr className="fc-job-row">
                    <td colSpan={6}>
                      <div className="fc-job-head">
                        <span className="grow">{r.job_number ? <b>{r.job_number} · </b> : ''}{r.name}</span>
                        <span className="fc-job-sum">Charge-out {money(r.revenue)} · Cost {r.costComplete ? money(r.cost) : 'partial'} · <b className={marginClass(r.margin)}>Margin {r.margin === null ? '—' : money(r.margin)}{r.marginPct !== null ? ` (${pct(r.marginPct)})` : ''}</b></span>
                      </div>
                    </td>
                  </tr>
                  {r.breakdown.map((b, i) => (
                    <tr key={i}>
                      <td>{b.engineer_name}</td>
                      <td>{b.role || <span className="muted">—</span>}</td>
                      <td className="num">{b.fteDays.toFixed(1)}</td>
                      <td className="num">{b.charge_rate ? money(b.charge_rate) : <span className="muted">—</span>}</td>
                      <td className="num">{money(b.revenue)}</td>
                      <td className="num">{b.costSeen ? money(b.cost) : <span className="muted">hidden</span>}</td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>

            <div className="print-legend">
              <span>Charge-out = FTE-days × project role rate. Cost = FTE-days × resource cost rate. Margin = charge-out − cost.</span>
              <span>“partial / hidden” = a resource's cost rate isn't visible to you, so margin is omitted.</span>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
