import { useState } from 'react';
import { Engineer, Leave } from '../lib/api';
import { AmountField } from './AmountField';
import { HistoryButton } from './History';

const LEAVE_TYPES = ['Annual Leave', 'Personal / Carer\'s Leave', 'RDO', 'Leave without Pay', 'Long Service Leave', 'Other'];
const STATUSES = ['Submitted', 'Approved', 'Declined'];

interface Props {
  value: Partial<Leave>;
  engineers: Engineer[];
  canEdit: boolean;
  onClose: () => void;
  onSave: (l: Partial<Leave>) => void;
  onDelete: (id: number) => void;
}

export function LeaveModal({ value, engineers, canEdit, onClose, onSave, onDelete }: Props) {
  const [l, setL] = useState<Partial<Leave>>({ ...value });
  const set = (k: keyof Leave, v: unknown) => setL((p) => ({ ...p, [k]: v }));

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{l.id ? 'Edit leave' : 'New leave'}</h2>
        <div className="body">
          <div className="field">
            <label>Resource</label>
            <select value={l.engineer_id ?? ''} disabled={!canEdit} onChange={(e) => set('engineer_id', Number(e.target.value))}>
              <option value="" disabled>Select resource…</option>
              {engineers.filter((e) => e.active).sort((a, b) => a.name.localeCompare(b.name)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </div>
          <div className="row2">
            <div className="field">
              <label>Type</label>
              <select value={l.type ?? 'Annual Leave'} disabled={!canEdit} onChange={(e) => set('type', e.target.value)}>
                {LEAVE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Status</label>
              <select value={l.approval_status ?? 'Submitted'} disabled={!canEdit} onChange={(e) => set('approval_status', e.target.value)}>
                {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>
          <div className="row2">
            <div className="field">
              <label>Start</label>
              <input type="date" value={l.start_date ?? ''} disabled={!canEdit} onChange={(e) => set('start_date', e.target.value)} />
            </div>
            <div className="field">
              <label>End</label>
              <input type="date" value={l.end_date ?? ''} disabled={!canEdit} onChange={(e) => set('end_date', e.target.value)} />
            </div>
          </div>
          <AmountField value={l.percent ?? 100} disabled={!canEdit} onChange={(v) => set('percent', v)} />
          <div className="field">
            <label>Reason / notes</label>
            <textarea rows={2} value={l.description ?? ''} disabled={!canEdit} onChange={(e) => set('description', e.target.value)} placeholder="e.g. afternoon off to collect car from mechanic" />
          </div>
        </div>
        <div className="foot">
          {value.id && <HistoryButton show={canEdit} scope={{ scope: 'leave', id: value.id }} title="this leave" />}
          {l.id && canEdit && <button className="btn left" style={{ color: 'var(--over)' }} onClick={() => onDelete(l.id!)}>Delete</button>}
          <button className="btn" onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</button>
          {canEdit && (
            <button className="btn primary" disabled={!l.engineer_id || !l.start_date || !l.end_date} onClick={() => onSave(l)}>Save</button>
          )}
        </div>
      </div>
    </div>
  );
}
