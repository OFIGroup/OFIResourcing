import { useCallback, useState } from 'react';

// A column whose width the user can drag (and that is remembered in this browser).
//   const [w, startDrag, reset] = useColWidth('ofi_some_col_w', 300, 200, 700);
//   <th style={{ width: w }}> … <span className="col-resize" onPointerDown={startDrag} onDoubleClick={reset} /></th>
export function useColWidth(storeKey: string, initial: number, min: number, max: number) {
  const clamp = (v: number) => Math.max(min, Math.min(max, Math.round(v)));
  const [w, setW] = useState<number>(() => {
    try { const v = Number(localStorage.getItem(storeKey)); return Number.isFinite(v) && v > 0 ? clamp(v) : initial; } catch { return initial; }
  });
  const save = (v: number) => { try { localStorage.setItem(storeKey, String(v)); } catch { /* private mode etc. */ } };

  const startDrag = useCallback((e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const startX = e.clientX, startW = w;
    let last = startW;
    const move = (ev: PointerEvent) => { last = clamp(startW + ev.clientX - startX); setW(last); };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      document.body.style.cursor = ''; document.body.style.userSelect = '';
      save(last);
    };
    document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }, [w]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = useCallback(() => { setW(initial); save(initial); }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps
  return [w, startDrag, reset] as const;
}
