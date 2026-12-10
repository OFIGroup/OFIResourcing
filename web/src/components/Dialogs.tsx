import { useEffect, useRef, useState } from 'react';

// The app's own confirm / prompt dialogs, in place of the browser's confirm() and prompt() pop-ups.
//   if (!(await confirmDialog('Delete this requirement?\n\nIt can be restored for 30 days.'))) return;
//   const pw = await promptDialog('New password for Sam:', { inputType: 'password' });
// The first paragraph of the message is shown as the question, the rest as detail. <DialogHost/> is mounted
// once (main.tsx) and shows one dialog at a time.

interface Opts { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; }
interface PromptOpts extends Opts { inputType?: string; placeholder?: string; initial?: string; }
interface Pending extends PromptOpts { kind: 'confirm' | 'prompt'; message: string; resolve: (v: boolean | string | null) => void; }

let enqueue: ((p: Pending) => void) | null = null;

/** Ask a yes / no question in an in-page dialog. Resolves true when confirmed. */
export function confirmDialog(message: string, opts: Opts = {}): Promise<boolean> {
  return new Promise((resolve) => {
    if (!enqueue) { resolve(window.confirm(message)); return; } // host not mounted (shouldn't happen) — fall back
    enqueue({ kind: 'confirm', message, ...opts, resolve: (v) => resolve(v === true) });
  });
}
/** Ask for a line of text. Resolves the text, or null when cancelled / left empty. */
export function promptDialog(message: string, opts: PromptOpts = {}): Promise<string | null> {
  return new Promise((resolve) => {
    if (!enqueue) { resolve(window.prompt(message)); return; }
    enqueue({ kind: 'prompt', message, ...opts, resolve: (v) => resolve(typeof v === 'string' && v ? v : null) });
  });
}

// what the confirm button says, taken from how the question starts ("Delete this…?" → Delete)
const VERBS: [RegExp, string, boolean][] = [
  [/^permanently remove/i, 'Remove', true], [/^delete/i, 'Delete', true], [/^remove/i, 'Remove', true], [/^clear/i, 'Clear', true],
  [/^take /i, 'Take off', true], [/^import/i, 'Import', true], [/^archive/i, 'Archive', false], [/^restore/i, 'Restore', false], [/^apply/i, 'Apply', false],
];

export function DialogHost() {
  const [queue, setQueue] = useState<Pending[]>([]);
  const [text, setText] = useState('');
  const okRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    enqueue = (p) => setQueue((q) => [...q, p]);
    return () => { enqueue = null; };
  }, []);
  const cur = queue[0];
  useEffect(() => {
    if (!cur) return;
    setText(cur.initial ?? '');
    // focus the input (prompt) or the confirm button, so Enter answers it
    const t = setTimeout(() => (cur.kind === 'prompt' ? inputRef.current : okRef.current)?.focus(), 0);
    return () => clearTimeout(t);
  }, [cur]);
  if (!cur) return null;

  const done = (v: boolean | string | null) => { cur.resolve(v); setQueue((q) => q.slice(1)); };
  const cancel = () => done(cur.kind === 'prompt' ? null : false);
  const ok = () => done(cur.kind === 'prompt' ? text : true);
  const [head, ...rest] = cur.message.split(/\n\s*\n/);
  const verb = VERBS.find(([re]) => re.test(cur.message.trim()));
  const label = cur.confirmLabel ?? (cur.kind === 'prompt' ? 'OK' : verb?.[1] ?? 'OK');
  const danger = cur.danger ?? (cur.kind === 'confirm' && !!verb?.[2]);
  return (
    <div className="modal-bg dlg-bg" onMouseDown={cancel}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } }}>
      <div className="modal dlg" role="alertdialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
        {cur.title && <h2>{cur.title}</h2>}
        <div className="body">
          <div className="dlg-head">{head}</div>
          {rest.map((para, i) => <div className="dlg-text" key={i}>{para}</div>)}
          {cur.kind === 'prompt' && (
            <input ref={inputRef} type={cur.inputType ?? 'text'} value={text} placeholder={cur.placeholder} autoComplete="off"
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && text) { e.preventDefault(); ok(); } }} />
          )}
        </div>
        <div className="foot">
          <button className="btn" onClick={cancel}>{cur.cancelLabel ?? 'Cancel'}</button>
          <button ref={okRef} className={`btn ${danger ? 'danger' : 'primary'}`} disabled={cur.kind === 'prompt' && !text} onClick={ok}>{label}</button>
        </div>
      </div>
    </div>
  );
}
