import { useEffect, useState } from 'react';
import { api, BinEntry, HistoryBatch, HistoryScope } from '../lib/api';
import { fmtFull } from '../lib/dates';
import { confirmDialog } from './Dialogs';

// Change history, shared by the whole app: a small History button that any dialog / row / toolbar can show,
// the list it opens (who changed what, newest first), and the recycle bin (deleted in the last 30 days).

/** fired after something is restored, so every open view reloads its data */
export const DATA_CHANGED = 'ofi-data-changed';
const announceChange = () => window.dispatchEvent(new Event(DATA_CHANGED));
/** run `reload` whenever a restore (anywhere in the app) changes the data */
export function useDataChanged(reload: () => void) {
  useEffect(() => {
    const h = () => reload();
    window.addEventListener(DATA_CHANGED, h);
    return () => window.removeEventListener(DATA_CHANGED, h);
  }); // (re-subscribed each render so `reload` is never stale)
}

const when = (iso: string) => new Date(iso).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
// dates inside the logged values read better the way the rest of the app shows them
const pretty = (s: string) => s.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (d) => fmtFull(d));
const who = (b: { user_name: string | null; user: string | null }) => b.user_name || b.user || 'System';
const ACTION: Record<string, string> = { added: 'Added', changed: 'Changed', deleted: 'Deleted', note: '' };

export function HistoryList({ scope, onRestored }: { scope: HistoryScope; onRestored?: () => void }) {
  const [rows, setRows] = useState<HistoryBatch[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(scope);
  const load = () => api.history(scope).then((r) => { setRows(r); setErr(''); }).catch((e) => setErr((e as Error).message));
  useEffect(() => { setRows(null); load(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  async function restore(b: HistoryBatch) {
    if (!await confirmDialog(`Restore what was deleted here?\n\n${b.items.filter((i) => i.action === 'deleted').map((i) => `${i.kind}: ${pretty(i.title)}`).slice(0, 8).join('\n')}`)) return;
    setBusy(true);
    try { await api.restoreDeleted(b.batch); await load(); announceChange(); onRestored?.(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  if (err && !rows) return <div className="muted" style={{ padding: 10, color: 'var(--over)' }}>{err}</div>;
  if (!rows) return <div className="muted" style={{ padding: 10 }}>Loading history…</div>;
  if (!rows.length) return <div className="muted" style={{ padding: 10 }}>No changes in the last 30 days. History is kept for 30 days.</div>;
  return (
    <div className="hx-list">
      {err && <div className="hx-err">{err}</div>}
      {rows.map((b) => (
        <div className="hx-batch" key={b.batch}>
          <div className="hx-head">
            <b>{who(b)}</b>
            <span className="hx-label">{b.label}</span>
            <span className="hx-when" title={b.at}>{when(b.at)}</span>
            {b.restorable && <button className="btn hx-restore" disabled={busy} onClick={() => restore(b)} title="Put back what this deleted (possible for 30 days)">Restore</button>}
            {b.restored && <span className="hx-tag">restored</span>}
          </div>
          {b.items.map((it, i) => (
            <div className={`hx-item ${it.action}`} key={i}>
              <span className="hx-act">{ACTION[it.action]}</span>
              <span className="hx-what"><span className="hx-kind">{it.kind}</span> {pretty(it.title)}</span>
              {it.changes.length > 0 && (
                <div className="hx-changes">
                  {it.changes.slice(0, 14).map((c, j) => (
                    <div key={j}><span className="hx-field">{pretty(c.field)}</span> <span className="hx-from">{pretty(c.from)}</span> <span className="hx-arrow">→</span> <span className="hx-to">{pretty(c.to)}</span></div>
                  ))}
                  {it.changes.length > 14 && <div className="muted">…and {it.changes.length - 14} more</div>}
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function HistoryModal({ scope, title, onClose }: { scope: HistoryScope; title: string; onClose: () => void }) {
  // a project / resource can show just its own details, or everything that happened on it
  const canDeepen = scope.scope === 'project' || scope.scope === 'engineer';
  const [deep, setDeep] = useState(canDeepen ? (scope as { deep?: boolean }).deep !== false : false);
  const eff: HistoryScope = canDeepen ? ({ ...scope, deep } as HistoryScope) : scope;
  return (
    <div className="modal-bg" onMouseDown={(e) => { e.stopPropagation(); onClose(); }}>
      <div className="modal hx-modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>History — {title}</h2>
        <div className="body">
          {canDeepen && (
            <label className="hx-deep">
              <input type="checkbox" checked={deep} onChange={(e) => setDeep(e.target.checked)} />
              {scope.scope === 'project' ? 'Include its allocations, requirements and open roles' : 'Include their allocations, leave and time off'}
            </label>
          )}
          <HistoryList scope={eff} />
        </div>
        <div className="foot"><button className="btn" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

/** The History button. `compact` = icon only (for list rows). Renders nothing when `show` is false. */
export function HistoryButton({ scope, title, compact = false, show = true, className = '' }: {
  scope: HistoryScope; title: string; compact?: boolean; show?: boolean; className?: string;
}) {
  const [open, setOpen] = useState(false);
  if (!show) return null;
  return (
    <>
      <button type="button" className={`btn hx-btn${compact ? ' compact' : ''} ${className}`} title={`Change history — who changed what on ${title}`}
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <span className="hx-ico" aria-hidden>🕘</span>{compact ? null : ' History'}
      </button>
      {open && <HistoryModal scope={scope} title={title} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Deleted in the last 30 days — restore puts the item (and what went with it) back. */
export function RecycleBin({ flash, onRestored }: { flash: (m: string, err?: boolean) => void; onRestored?: () => void }) {
  const [rows, setRows] = useState<BinEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.recycleBin().then(setRows).catch((e) => flash((e as Error).message, true));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));
  async function restore(b: BinEntry) {
    setBusy(true);
    try {
      const r = await api.restoreDeleted(b.batch);
      flash(`Restored ${r.restored} item${r.restored === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} were already back)` : ''}`);
      await load(); announceChange(); onRestored?.();
    } catch (e) { flash((e as Error).message, true); }
    finally { setBusy(false); }
  }
  if (!rows) return <div className="muted" style={{ padding: 8 }}>Loading…</div>;
  if (!rows.length) return <div className="muted" style={{ padding: 8 }}>The recycle bin is empty. Anything deleted stays here for 30 days.</div>;
  return (
    <div className="manage-list">
      {rows.map((b) => (
        <div className="manage-row hx-binrow" key={b.batch}>
          <span className="grow">
            <span className="nm-line">{pretty(b.title)}{b.count > 1 ? <span className="muted"> + {b.count - 1} item{b.count === 2 ? '' : 's'} that went with it</span> : null}</span>
            <span className="muted hx-binmeta" title={b.detail.map(pretty).join('\n')}>
              Deleted by {who(b)} · {when(b.at)} · {daysLeft(b.expires_at)} day{daysLeft(b.expires_at) === 1 ? '' : 's'} left
            </span>
          </span>
          <button className="btn" disabled={busy} onClick={() => restore(b)}>Restore</button>
        </div>
      ))}
    </div>
  );
}
