import { useState } from 'react';
import { api, Project } from './api';

// Row order on the Allocation grid and on Project demand's Required resources board.
//  - "Sort by" (and its direction) is a personal view setting, remembered in this browser.
//  - A manual order (rows dragged into place) belongs to the project and is saved with it, so everyone sees it.

export interface SortState<M extends string> { mode: M; desc: boolean; }
export function storedSort<M extends string>(storeKey: string, modes: readonly M[], fallback: M): SortState<M> {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey) || 'null');
    if (v && modes.includes(v.mode)) return { mode: v.mode, desc: !!v.desc };
  } catch { /* ignore */ }
  return { mode: fallback, desc: false };
}
export const saveSort = (storeKey: string, s: SortState<string>) => { try { localStorage.setItem(storeKey, JSON.stringify(s)); } catch { /* ignore */ } };

// what was saved this session (the project list the screens are given may be a little stale)
const cache = new Map<string, string[]>();
export function loadOrder(kind: 'grid' | 'demand', project: Project | null | undefined): string[] {
  if (!project) return [];
  const c = cache.get(kind + project.id);
  if (c) return c;
  try { const v = JSON.parse((kind === 'grid' ? project.grid_order : project.demand_order) || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
}
export function saveOrder(kind: 'grid' | 'demand', projectId: number, keys: string[]) {
  cache.set(kind + projectId, keys);
  return api.updateProject(projectId, kind === 'grid' ? { grid_order: JSON.stringify(keys) } : { demand_order: JSON.stringify(keys) });
}

/** blanks last whichever way the column is sorted */
export function textCompare(x: string, y: string, dir: number) {
  if (!x !== !y) return x ? -1 : 1;
  return dir * x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Drag rows into a new order. `keys` = the rows as shown now.
 *   <tr className={'…' + dnd.cls(key)} {...dnd.row(key)}> <td><span className="row-grip" {...dnd.grip(key)}>⋮⋮</span> …
 */
export function useRowDrag(keys: string[], onReorder: (keys: string[]) => void) {
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ key: string; after: boolean } | null>(null);
  const reset = () => { setDrag(null); setOver(null); };
  return {
    grip: (key: string) => ({
      draggable: true,
      title: 'Drag to move this row',
      onDragStart: (e: React.DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', key); setDrag(key); },
      onDragEnd: reset,
      onClick: (e: React.MouseEvent) => e.stopPropagation(),
      onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
      onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
    }),
    row: (key: string) => ({
      onDragOver: (e: React.DragEvent) => {
        if (!drag) return;
        e.preventDefault(); e.dataTransfer.dropEffect = 'move';
        const r = e.currentTarget.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        setOver((o) => (o && o.key === key && o.after === after ? o : { key, after }));
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        if (drag && drag !== key) {
          const r = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          const ks = keys.filter((k) => k !== drag);
          ks.splice(ks.indexOf(key) + (after ? 1 : 0), 0, drag);
          onReorder(ks);
        }
        reset();
      },
    }),
    cls: (key: string) => (drag === key ? ' row-dragging' : over && over.key === key && drag !== key ? (over.after ? ' row-drop-after' : ' row-drop-before') : ''),
  };
}
