import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { db, initSchema, getMeta, setMeta, purgeAudit } from './lib/db.js';
import { authenticate, hashPassword } from './lib/auth.js';
import { authRouter } from './routes/auth.js';
import { engineersRouter } from './routes/engineers.js';
import { projectsRouter } from './routes/projects.js';
import { allocationsRouter, coalesceAll } from './routes/allocations.js';
import { leaveRouter } from './routes/leave.js';
import { requirementsRouter } from './routes/requirements.js';
import { rolesRouter } from './routes/roles.js';
import { roleLinesRouter } from './routes/roleLines.js';
import { unavailabilityRouter } from './routes/unavailability.js';
import { miscRouter } from './routes/misc.js';
import { importResourcing } from './lib/import-xlsx.js';
import { auditMiddleware } from './lib/audit.js';
import { historyRouter } from './routes/history.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Standard role types, in reverse priority order (lowest → highest). Declared before the
// startup calls below so seedRolesIfEmpty() can use it (const is not hoisted-initialised).
const STANDARD_ROLES = [
  'Undergraduate', 'Graduate', 'Draftsperson', 'Designer', 'Junior Engineer', 'Senior Designer',
  'Engineer', 'Lead Engineer', 'Engineering Coordinator', 'Engineering Technician', 'Senior Engineer',
  'Engineering Manager', 'Head of Engineering',
];

initSchema();
seedAdmin();
maybeAutoImport();
seedRolesIfEmpty();
coalesceAll(); // heal any week-by-week grid fragments left in the DB (safe: merges only identical, contiguous rows)

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(authenticate);
app.use(auditMiddleware); // after authenticate: change history records who made each change

app.use('/api/auth', authRouter);
app.use('/api/engineers', engineersRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/allocations', allocationsRouter);
app.use('/api/leave', leaveRouter);
app.use('/api/requirements', requirementsRouter);
app.use('/api/roles', rolesRouter);
app.use('/api/role-lines', roleLinesRouter);
app.use('/api/unavailability', unavailabilityRouter);
app.use('/api/history', historyRouter);
app.use('/api', miscRouter);

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// Serve the built frontend (web/dist copied to server/public in Docker).
const publicDir = path.resolve(__dirname, '../public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(publicDir, 'index.html'));
  });
}

// drop change-history entries older than 30 days, every six hours (also done once at start-up)
setInterval(() => { try { purgeAudit(); } catch (e) { console.warn('History clean-up failed:', e.message); } }, 6 * 3600 * 1000).unref();

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`OFI Resourcing API listening on http://localhost:${PORT}`));

// --- startup helpers ---------------------------------------------------------

function seedAdmin() {
  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (count > 0) return;
  const email = (process.env.ADMIN_EMAIL || 'admin@ofigroup.com.au').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'admin';
  db.prepare('INSERT INTO users(email, name, password_hash, role) VALUES(?,?,?,?)')
    .run(email, 'Administrator', hashPassword(password), 'leadership');
  console.log(`Seeded admin user: ${email} / ${password}  (change this in settings)`);
}

// Standard role types, in reverse priority order (lowest → highest).
function seedRolesIfEmpty() {
  if (db.prepare('SELECT COUNT(*) c FROM roles').get().c > 0) return;
  const ins = db.prepare('INSERT OR IGNORE INTO roles(name, sort_order) VALUES(?,?)');
  STANDARD_ROLES.forEach((name, i) => ins.run(name, i));
  console.log(`Seeded ${STANDARD_ROLES.length} standard roles`);
}

function maybeAutoImport() {
  if (getMeta('imported')) return;
  const seedFile = path.resolve(__dirname, '../seed-data/resourcing.xlsx');
  if (!fs.existsSync(seedFile)) return;
  try {
    const result = importResourcing(seedFile);
    setMeta('imported', new Date().toISOString());
    console.log('Auto-imported resourcing data:', result);
  } catch (e) {
    console.warn('Auto-import skipped:', e.message);
  }
}
