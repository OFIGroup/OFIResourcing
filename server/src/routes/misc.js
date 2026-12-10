import { Router } from 'express';
import multer from 'multer';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeUtilisation } from '../lib/utilisation.js';
import { computeCosting, computeJobForecast } from '../lib/costing.js';
import { importResourcing } from '../lib/import-xlsx.js';
import { buildWorkbook } from '../lib/export-xlsx.js';
import { requireAdmin, requireAuth, requireEditor } from '../lib/auth.js';
import { visibleEngineerIds } from '../lib/visibility.js';
import { db, setAuditContext } from '../lib/db.js';

export const miscRouter = Router();
const upload = multer({ dest: os.tmpdir() });

miscRouter.get('/utilisation', requireAuth, (req, res) => {
  const { from, to, weekends } = req.query;
  if (!from || !to) return res.status(400).json({ error: 'from and to required (YYYY-MM-DD)' });
  res.json(computeUtilisation(from, to, { includeWeekends: weekends === '1', visibleIds: visibleEngineerIds(req.user) }));
});

// Forecast cost / charge-out / margin per project for a window (leadership & managers only).
miscRouter.get('/costing', requireEditor, (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: 'from and to required (YYYY-MM-DD)' });
  res.json(computeCosting(from, to, req.user));
});

// Whole-of-job forecast margin (per project, full span) with a per-person breakdown.
miscRouter.get('/forecast', requireEditor, (req, res) => {
  res.json(computeJobForecast(req.user));
});

// Admin: re-import the resourcing spreadsheet (replaces engineers/projects/allocations).
// Upload a .xlsx, or POST with no file to re-seed from the bundled spreadsheet (a reset).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
miscRouter.post('/import', requireAdmin, upload.single('file'), (req, res) => {
  try {
    const file = req.file ? req.file.path : path.resolve(__dirname, '../../seed-data/resourcing.xlsx');
    // include Resources/Projects/Roles detail sheets unless explicitly disabled (?details=0)
    const details = !(req.query.details === '0' || req.body?.details === '0' || req.body?.details === 'false');
    // (the upload is read asynchronously, so the change-history context is set again here)
    setAuditContext({ user: req.user?.email, name: req.user?.name, label: 'Imported from Excel (replaced resources, projects and allocations)', kind: 'import' });
    const result = importResourcing(file, { details });
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

// Export everything to an .xlsx (full backup incl. cost & charge-out rates) — leadership only.
miscRouter.get('/export.xlsx', requireAdmin, (_req, res) => {
  const buf = buildWorkbook();
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="OFI Resourcing ${stamp}.xlsx"`);
  res.send(buf);
});

// Lightweight stats for the dashboard header.
miscRouter.get('/stats', (_req, res) => {
  res.json({
    engineers: db.prepare('SELECT COUNT(*) c FROM engineers WHERE active=1').get().c,
    projects: db.prepare('SELECT COUNT(*) c FROM projects').get().c,
    allocations: db.prepare('SELECT COUNT(*) c FROM allocations').get().c,
    leave: db.prepare('SELECT COUNT(*) c FROM leave').get().c,
  });
});
