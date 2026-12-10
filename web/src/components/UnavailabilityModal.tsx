import { useState } from 'react';
import { Engineer, Unavailability } from '../lib/api';
import { AmountField } from './AmountField';
import { HistoryButton } from './History';

const TYPES = ['Sick', 'Personal', 'Appointment', 'Other'];

interface Props {
  value: Partial<Unavailability>;
  engineers: Engineer[];
  canEdit: boolean;
  onClose: () => void;
  onSave: (u: Partial<Unavailability>) => void;
  onDelete: (id: number) => void;
}

export function UnavailabilityModal({ value, engineers, canEdit, onClose, onSave, onDelete }: Props) {
  const [u, setU] = useState<Partial<Unavailability>>({ ...value });
  const set = (k: keyof Unavailability, v: unknown) => setU((p) => ({ ...p, [k]: v }));

  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{u.id ? 'Edit time off' : 'Record time off'}</h2>
        <div className="body">
          <div className="field">
            <label>Resource</label>
            <select value={u.engineer_id ?? ''} disabled={!canEdit} onChange={(e) => set('engineer_id', Number(e.target.value))}>
              <option value="" disabled>Select resource…</option>
              {engineers.filter((e) => e.active).sort((a, b) => a.name.localeCompare(b.name)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </div>
          <div className="row2">
            <div className="field">
              <label>Type</label>
              <select value={u.type ?? 'Sick'} disabled={!canEdit} onChange={(e) => set('type', e.target.value)}>
                {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <AmountField value={u.percent ?? 100} disabled={!canEdit} onChange={(v) => set('percent', v)} />
          </div>
          <div className="row2">
            <div className="field">
              <label>From</label>
              <input type="date" value={u.start_date ?? ''} disabled={!canEdit} onChange={(e) => set('start_date', e.target.value)} />
            </div>
            <div className="field">
              <label>To</label>
              <input type="date" value={u.end_date ?? ''} disabled={!canEdit} onChange={(e) => set('end_date', e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label>Reason / note</label>
            <textarea rows={2} value={u.note ?? ''} disabled={!canEdit} onChange={(e) => set('note', e.target.value)} placeholder="e.g. afternoon off to collect car from mechanic" />
          </div>
        </div>
        <div className="foot">
          {value.id && <HistoryButton show={canEdit} scope={{ scope: 'unavailability', id: value.id }} title="this time off" />}
          {u.id && canEdit && <button className="btn left" style={{ color: 'var(--over)' }} onClick={() => onDelete(u.id!)}>Delete</button>}
          <button className="btn" onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</button>
          {canEdit && (
            <button className="btn primary" disabled={!u.engineer_id || !u.start_date || !u.end_date} onClick={() => onSave(u)}>Save</button>
          )}
        </div>
      </div>
    </div>
  );
}
