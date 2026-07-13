import { useState } from 'react';

// Partial-day picker: Full / Half / Quarter day presets plus a custom percentage.
export function AmountField({ value, disabled, onChange }: { value: number; disabled?: boolean; onChange: (pct: number) => void }) {
  const presets = [100, 50, 25];
  const [custom, setCustom] = useState(!presets.includes(value));
  return (
    <div className="field">
      <label>Amount of day</label>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <select disabled={disabled} value={custom ? 'custom' : String(value)}
          onChange={(e) => {
            if (e.target.value === 'custom') setCustom(true);
            else { setCustom(false); onChange(Number(e.target.value)); }
          }}>
          <option value="100">Full day (100%)</option>
          <option value="50">Half day (50%)</option>
          <option value="25">Quarter day (25%)</option>
          <option value="custom">Custom…</option>
        </select>
        {custom && (
          <>
            <input type="number" min={1} max={100} value={value} disabled={disabled} style={{ width: 70 }}
              onChange={(e) => onChange(Math.max(1, Math.min(100, Number(e.target.value) || 0)))} />
            <span className="hint">% of day</span>
          </>
        )}
      </div>
    </div>
  );
}
