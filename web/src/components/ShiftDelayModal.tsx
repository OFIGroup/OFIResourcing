import { useEffect, useState } from 'react';
import { api, Delay } from '../lib/api';
import { fmtFull } from '../lib/dates';
import { confirmDialog } from './Dialogs';

interface Props {
  projectId: number;
  projectLabel: string;
  defaultFrom: string;       // pre-fill the delay date (project start)
  flash: (m: string, err?: boolean) => void;
  onChanged: () => void;     // reload data in the other views
  onClose: () => void;
}

// Move a whole project in time, or insert / resize / remove delays.
export function ShiftDelayModal({ projectId, projectLabel, defaultFrom, flash, onChanged, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [shiftDays, setShiftDays] = useState('7');
  const [delayFrom, setDelayFrom] = useState(defaultFrom);
  const [delayDays, setDelayDays] = useState('7');
  const [delayMode, setDelayMode] = useState<'split' | 'extend'>('split');
  const [delays, setDelays] = useState<Delay[]>([]);
  const [resizeVals, setResizeVals] = useState<Record<number, string>>({});

  const loadDelays = () => api.listDelays(projectId).then(setDelays).catch(() => {});
  useEffect(() => { loadDelays(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function doShift(sign: 1 | -1) {
    const n = Math.trunc(Number(shiftDays)) * sign;
    if (!n) { flash('Enter a number of days', true); return; }
    setBusy(true);
    try {
      const r = await api.shiftProject(projectId, n);
      flash(`Shifted ${Math.abs(n)} day${Math.abs(n) === 1 ? '' : 's'} ${sign > 0 ? 'forward' : 'back'} — ${r.allocations} allocation(s), ${r.requirements} requirement(s)`);
      onChanged(); onClose();
    } catch (e) { flash((e as Error).message, true); } finally { setBusy(false); }
  }

  async function doDelay() {
    const n = Math.trunc(Number(delayDays));
    if (!n) { flash('Enter a number of days', true); return; }
    if (!delayFrom) { flash('Pick a date', true); return; }
    if (delayMode === 'split' && n < 0) { flash('Splitting needs a positive number of days', true); return; }
    setBusy(true);
    try {
      await api.delayProject(projectId, delayFrom, n, delayMode);
      flash(`Inserted a ${Math.abs(n)}-day ${delayMode} delay from ${delayFrom}`);
      onChanged(); loadDelays();
    } catch (e) { flash((e as Error).message, true); } finally { setBusy(false); }
  }

  async function doResize(d: Delay) {
    const n = Math.trunc(Number(resizeVals[d.id] ?? d.days));
    if (!n) { flash('Enter a non-zero number of days', true); return; }
    if (n === d.days) return;
    setBusy(true);
    try {
      await api.resizeDelay(projectId, d.id, n);
      flash(`Delay from ${d.from_date} resized to ${n} days`);
      onChanged(); loadDelays();
    } catch (e) { flash((e as Error).message, true); } finally { setBusy(false); }
  }

  async function doRemove(d: Delay) {
    if (!await confirmDialog(`Remove the ${d.days}-day delay from ${d.from_date}? Work after it pulls back in.`)) return;
    setBusy(true);
    try {
      await api.removeDelay(projectId, d.id);
      flash(`Removed the delay from ${d.from_date}`);
      onChanged(); loadDelays();
    } catch (e) { flash((e as Error).message, true); } finally { setBusy(false); }
  }

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" style={{ width: 480 }} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Shift / delay project</h2>
        <div className="body">
          <div className="hint">{projectLabel}</div>

          <div className="field">
            <label>Shift the whole project</label>
            <div className="row-inline">
              <input type="number" min={1} step={1} value={shiftDays} disabled={busy} style={{ width: 90 }} onChange={(e) => setShiftDays(e.target.value)} />
              <span className="hint">days</span>
              <button className="btn" disabled={busy} onClick={() => doShift(-1)}>← Back</button>
              <button className="btn primary" disabled={busy} onClick={() => doShift(1)}>Forward →</button>
            </div>
            <span className="hint">Moves every allocation and requirement for this project.</span>
          </div>

          <div className="field">
            <label>Insert a delay / break</label>
            <div className="row-inline">
              <span className="hint">from</span>
              <input type="date" value={delayFrom} disabled={busy} onChange={(e) => setDelayFrom(e.target.value)} />
              <input type="number" step={1} value={delayDays} disabled={busy} style={{ width: 80 }} onChange={(e) => setDelayDays(e.target.value)} />
              <span className="hint">days</span>
              <button className="btn primary" disabled={busy} onClick={doDelay}>Add</button>
            </div>
            <div className="row-inline" style={{ marginTop: 6 }}>
              <span className="hint">spanning work:</span>
              <label className="check"><input type="radio" name="delaymode" checked={delayMode === 'split'} onChange={() => setDelayMode('split')} /> split (free during the break)</label>
              <label className="check"><input type="radio" name="delaymode" checked={delayMode === 'extend'} onChange={() => setDelayMode('extend')} /> extend (finishes later)</label>
            </div>
            <span className="hint">Anything starting on/after the date moves later. <b>Split</b> frees the person during the gap; <b>extend</b> stretches their bar through.</span>
          </div>

          {delays.length > 0 && (
            <div className="field">
              <label>Delays on this project — resize or remove</label>
              {delays.map((d) => (
                <div className="row-inline delay-row" key={d.id}>
                  <span className="delay-when">{fmtFull(d.from_date)}<span className="hint"> · {d.mode}</span></span>
                  <input type="number" step={1} value={resizeVals[d.id] ?? String(d.days)} disabled={busy} style={{ width: 66 }}
                    onChange={(e) => setResizeVals((p) => ({ ...p, [d.id]: e.target.value }))} />
                  <span className="hint">days</span>
                  <button className="btn" disabled={busy} onClick={() => doResize(d)}>Resize</button>
                  <button className="btn ghost del" disabled={busy} title="Remove this delay (pull work back in)" onClick={() => doRemove(d)}>Remove</button>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="foot">
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
