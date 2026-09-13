import { useEffect, useMemo, useState } from 'react';
import { api, compareProjects, Costing, CostRow, Project } from '../lib/api';
import { fmtFull } from '../lib/dates';

interface Props {
  from: string;
  to: string;
  projects: Project[];
  flash: (m: string, err?: boolean) => void;
}

const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'AUD', maximumFractionDigits: 0 });

// Forecast cost / charge-out / margin per project over the current window.
export function CostsView({ from, to, projects, flash }: Props) {
  const [data, setData] = useState<Costing | null>(null);
  const [loading, setLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    setLoading(true);
    api.costing(from, to).then(setData).catch((e) => flash((e as Error).message, true)).finally(() => setLoading(false));
  }, [from, to, flash]);

  const order = useMemo(() => new Map(projects.slice().sort(compareProjects).map((p, i) => [p.id, i])), [projects]);
  const rows = useMemo(() => {
    const r = (data?.rows ?? []).filter((x) => showArchived || !x.archived);
    return r.slice().sort((a, b) => (order.get(a.project_id) ?? 1e9) - (order.get(b.project_id) ?? 1e9));
  }, [data, order, showArchived]);

  const totals = useMemo(() => rows.reduce((t, r) => ({
    fteDays: t.fteDays + r.fteDays, revenue: t.revenue + r.revenue,
    cost: t.cost + r.cost, costComplete: t.costComplete && r.costComplete,
  }), { fteDays: 0, revenue: 0, cost: 0, costComplete: true }), [rows]);

  const cell = (r: CostRow) => ({
    cost: r.costComplete ? money(r.cost) : <span className="muted" title="Some resources' cost rates aren't visible to you">partial</span>,
    margin: r.margin === null ? <span className="muted">—</span> : <span className={r.margin < 0 ? 'neg' : 'pos'}>{money(r.margin)}</span>,
  });

  return (
    <div className="costs-view">
      <div className="costs-head">
        <h2>Forecast costs</h2>
        <span className="muted">{fmtFull(from)} → {fmtFull(to)} · rates in $/day · {rows.length} project{rows.length === 1 ? '' : 's'} with allocations</span>
        <span className="spacer" />
        {(data?.rows ?? []).some((r) => r.archived) && (
          <label className="check"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> include archived</label>
        )}
      </div>
      {loading ? <div className="muted" style={{ padding: 16 }}>Loading…</div> : (
        <div className="costs-scroll">
          <table className="costs-table">
            <thead>
              <tr><th>Project</th><th className="num">FTE-days</th><th className="num">Charge-out</th><th className="num">Cost</th><th className="num">Margin</th></tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={5} className="muted" style={{ padding: 16 }}>No allocations with rates in this window.</td></tr>}
              {rows.map((r) => {
                const c = cell(r);
                return (
                  <tr key={r.project_id}>
                    <td>{r.job_number ? <b>{r.job_number}</b> : null} {r.name}{r.archived ? <span className="muted"> (archived)</span> : null}</td>
                    <td className="num">{r.fteDays.toFixed(1)}</td>
                    <td className="num">{money(r.revenue)}</td>
                    <td className="num">{c.cost}</td>
                    <td className="num">{c.margin}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="num">{totals.fteDays.toFixed(1)}</td>
                <td className="num">{money(totals.revenue)}</td>
                <td className="num">{totals.costComplete ? money(totals.cost) : <span className="muted">partial</span>}</td>
                <td className="num">{totals.costComplete ? <span className={totals.revenue - totals.cost < 0 ? 'neg' : 'pos'}>{money(totals.revenue - totals.cost)}</span> : <span className="muted">—</span>}</td>
              </tr>
            </tfoot>
          </table>
          <div className="hint" style={{ marginTop: 10 }}>
            Charge-out uses each project's per-role rates (Manage → Projects → Edit). Cost uses each resource's cost rate.
            Where a resource's cost rate isn't visible to you, its project shows <b>partial</b> and margin is hidden.
          </div>
        </div>
      )}
    </div>
  );
}
