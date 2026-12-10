# OFI Engineering — Resourcing

A Float-style capacity & utilisation planner. Engineers are rows on a daily Gantt-style
timeline; allocations are bars you can **drag to move**, **drag the edges to resize**, and
**drag onto another engineer to reassign**. Utilisation is computed live, leave overlays the
schedule, and over-allocated people are flagged in red.

## User manuals

- **[Tutorial](docs/TUTORIAL.md)** — step-by-step lessons for the everyday jobs. Start here.
- **[Help manual](docs/HELP.md)** — the reference: every screen, control and calculation.

Both are kept up to date with each release; the feature list below is an early summary and the manuals
are the current description of the app.

Built from your two spreadsheets:
- `OFI Engineering Resourcing.xlsx` → projects + allocations (imported on first run)
- `Leave Register.xlsx` → leave model (starts empty; add leave in-app)

## Features

- **Daily timeline** with Day / Week / Month zoom and Prev / Today / Next navigation.
- **Drag & drop**: move, resize, reassign allocations; drag across the blank strip under a
  person to create one (admin/PM only).
- **Live utilisation**: per-engineer sparkline + Free / Full / Over badge; days over 100%
  get a red tint behind the bars.
- **Project demand page**: per-project, per-role, time-phased required resources (in FTE)
  shown as a histogram of allocated-by-role vs required, with under-resourced days flagged.
  A **Fill required roles** panel lets you pick an available engineer (sorted by spare
  capacity in that window) and assign them to cover each requirement's role and period.
- **Under-resourced on the timeline**: filter to a project to get a Required-vs-allocated
  strip (green = met, red = short) across the days.
- **Working days per person**: set which weekdays each person works (e.g. Tue/Wed only);
  non-working days don't count toward capacity and are shaded on the timeline.
- **Leave & time off**: formal leave (annual/RDO/etc.) and a separate lightweight
  *unavailability* record for sick days / ad-hoc time off — both reduce availability.
- **Manage**: add/remove engineers and projects; edit each person's role/discipline and
  working days; manage user logins (admin); **Export / Import Excel**.
- **Excel import/export**: export everything to an `.xlsx` in your original resourcing layout,
  with Leave, Unavailability and Requirements on their own sheets; re-import the same format.
- **Fortnight PDF**: a printable team sheet of the next two weeks' upcoming works per engineer,
  with leave/sick shown as blanked-out days (print → Save as PDF).
- **Filters**: by project or engineer; toggle weekend shading.
- **Access levels**: Leadership / HR and Managers can edit; Supervisors and Employees are view only
  (see the Help manual).
- **Multi-user**: log in concurrently; SQLite stores everything on a Docker volume.

## Run with Docker (recommended)

```bash
cd ofi-resourcing
docker compose up --build
```

Open <http://localhost:4000>. On first start it seeds an admin user and imports the
bundled resourcing spreadsheet.

**Default login:** `admin@ofigroup.com.au` / `admin`

> ⚠️ Before putting this on your network, change `JWT_SECRET`, `ADMIN_EMAIL`, and
> `ADMIN_PASSWORD` in `docker-compose.yml`.

### Where your data lives (important)

The SQLite database is stored in a visible **`data/` folder next to the app** (bind-mounted to
`/data` in the container). This means:

- Rebuilding (`docker compose up -d --build`) or re-copying the app folder **does not** touch
  your data — the `data/` folder is never overwritten.
- **Back up your data by copying the `data/` folder** (or use Manage → Export Excel).
- To move data to another machine: copy the `data/` folder across (or Export → Import).
- To start completely fresh: stop the app and delete the `data/` folder.

Note: the data does **not** live inside the distributable zip — a fresh copy starts from the
bundled `seed-data/resourcing.xlsx` until you import your real data or drop in a `data/` folder.

## Run locally (development)

Two terminals:

```bash
# 1) API on :4000
cd server && npm install && npm run dev

# 2) Vite dev server on :5173 (proxies /api to :4000)
cd web && npm install && npm run dev
```

Open <http://localhost:5173>.

## Users, logins & changing the admin password

Sign in as an admin and open **Manage → Users**. From there you can:

- **Add a login** — name, email, password, and role.
- **Change an access level** — the per-user dropdown (Leadership / HR, Manager, Supervisor, Employee).
- **Reset a password** — including the admin's own. This is how you change the default
  admin password after first run.
- **Remove a login** — the `×` (you can't delete yourself or the last admin).

Access levels: Leadership / HR (everything, including user management), Manager (can edit; sees their
team and projects), Supervisor and Employee (view only).

The default admin (`admin@ofigroup.com.au` / `admin`, configurable via `ADMIN_EMAIL` /
`ADMIN_PASSWORD` env on first run) should have its password changed here once you're in.

## Excel import / export

Open **Manage** (bottom of the dialog):

- **Export Excel** — downloads an `.xlsx` in the original resourcing layout (category → project →
  allocation rows, % as fractions, real dates), plus **Leave**, **Unavailability** and
  **Requirements** sheets. Available to any signed-in user.
- **Import Excel** (admin) — upload a workbook in that format. It **replaces** engineers, projects
  and allocations; the Leave / Unavailability / Requirements sheets are replaced only if present
  in the file. Round-trips with the export.

Equivalent API (admin): `POST /api/import` (multipart `file`, or no file to re-seed the bundled
sheet) and `GET /api/export.xlsx`. To swap the bundled seed file, replace
`server/seed-data/resourcing.xlsx`.

## Fortnight PDF

The **Fortnight PDF** button (top bar) opens a printable two-week team sheet: each engineer's
upcoming works (job numbers per day) with leave/sick days blanked out. The browser print dialog
opens automatically — choose **Save as PDF**.

## How utilisation is calculated

For each engineer and each working day, utilisation = the sum of `percent` across all
allocations covering that day. 100% = one full-time person. Weekends are excluded unless
"Weekends" is ticked.

Allocation bars are coloured by **project**. The small **utilisation sparkline under each
engineer's name** is coloured by their weekly peak load: **blue** = under 100%, **gold** =
exactly 100% (fully allocated), **red** = over 100% (overallocated).

A person's **effective availability** on a day folds in their working days, formal leave,
and ad-hoc unavailability: non-working day → 0; otherwise `1 − leave% − unavailability%`
(clamped to 0). The **project demand** view compares the sum of *effective* allocated FTE
(stacked by role) against the project's required FTE; any day where allocated < required is
**under-resourced**. Requirements are per role (blank role = total demand) and time-phased,
so a project can need 3 Engineers in one phase and 1 Drafter in the next.

## Architecture

```
server/   Node + Express + better-sqlite3 (JWT auth, REST API, xlsx importer)
web/      React + Vite + TypeScript (custom drag/drop resource timeline)
Dockerfile / docker-compose.yml   single image: API serves the built frontend
```

Key API endpoints (all under `/api`): `auth/login`, `engineers`, `projects`,
`allocations`, `leave`, `unavailability`, `requirements`, `utilisation`, `import`, `stats`.

## Branding

Themed to the OFI Mini Style Guide: primary blue `#005587`, accent gold `#FF9E1B`
(CSS variables `--ofi-blue` / `--ofi-gold` in `web/src/styles.css`). The official logo lives
at `web/public/ofi-logo.png` (served at `/ofi-logo.png`) — replace that file to swap it.

## Likely tweaks

- Collapse weekends entirely (currently shaded but still occupy width).
- A Users/Engineers/Projects admin screen in the UI.
- Project-grouped view (rows = projects) in addition to engineer view.
- Export back to Excel.
