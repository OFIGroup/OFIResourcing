# OFI Engineering Resourcing — Help Manual

**Covers version 2.8 · last updated 10 December 2026**

This is the reference manual: what every screen, button and number means. If you are new to the app,
start with the [Tutorial](TUTORIAL.md), which walks through the common jobs step by step.

## Contents

1. [The ideas behind the app](#1-the-ideas-behind-the-app)
2. [Signing in and access levels](#2-signing-in-and-access-levels)
3. [The top bar](#3-the-top-bar)
4. [Resource Timeline](#4-resource-timeline)
5. [Project demand](#5-project-demand)
6. [Allocation grid](#6-allocation-grid)
7. [Pipeline Overview](#7-pipeline-overview)
8. [Manage](#8-manage)
9. [Leave and time off](#9-leave-and-time-off)
10. [Change history and the recycle bin](#10-change-history-and-the-recycle-bin)
11. [Printed reports](#11-printed-reports)
12. [Excel export and import](#12-excel-export-and-import)
13. [How the numbers are worked out](#13-how-the-numbers-are-worked-out)
14. [Things that are remembered](#14-things-that-are-remembered)
15. [Troubleshooting](#15-troubleshooting)
16. [Glossary](#16-glossary)

---

## 1. The ideas behind the app

| Term | Meaning |
|---|---|
| **Resource** | A person (or an external contractor) who can be given work. Each has a role / discipline, working days and a department. |
| **Project** | A job. It has a job number, name, client, category, project manager and optional hard deadline. |
| **Allocation** | A resource's time on a project: a percentage of their time between two dates, in a role, optionally with a task. |
| **Requirement** | A statement that a project needs so many people (FTE) in a role between two dates, whether or not anyone is assigned yet. |
| **Open role** | A role planned on the Allocation grid, with hours per week, that nobody fills yet. |
| **Line** | One role doing one task on a project, for example *Senior Engineer · Drawing reviews*. Requirements, allocations and open roles that share a role and a task are the same line. |
| **FTE** | Full-time equivalent. 1 FTE is one person full time; 0.5 FTE is half a person. An allocation of 50% is 0.5 FTE. |

Two rules explain most of what you see:

- **What a line needs is the larger of its requirement and what is on the allocation grid.** If a
  requirement asks for 0.5 FTE and someone is allocated at 80%, the line needs 0.8 FTE. It does not matter
  whether demand was typed into Project demand or planned on the grid: it is one line.
- **Anything a line needs that no person covers is unfilled.** Unfilled demand shows as "short" in Project
  demand, as an unassigned row on the Allocation grid, and under "unfilled roles" in the Pipeline Overview.

Weeks run Monday to Sunday. Weekends are left out of FTE figures.

---

## 2. Signing in and access levels

Open the app in your browser and sign in with the email and password your administrator gave you.
**Sign out** is at the far right of the top bar.

| Access level | Can edit | Sees |
|---|---|---|
| **Leadership / HR** | Yes | Everyone and everything, including rates, and manages user logins. |
| **Manager** | Yes | Their team(s) and anyone on projects they manage. |
| **Supervisor** | No (view only) | Their team's allocations. No rates. |
| **Employee** | No (view only) | Their own and their team's allocations. No rates. |

View-only users do not see the Pipeline Overview, Manage or Pipeline PDF, and the edit controls described
in this manual are hidden or disabled for them. Change history is visible to Leadership and Managers only.

---

## 3. The top bar

| Control | What it does |
|---|---|
| **v2.8 badge** | The version of the app that is running. |
| **Resource Timeline** | Who is doing what, day by day. |
| **Project demand** | One project: what it needs and who is covering it. |
| **Allocation grid** | One project: hours per person per week, spreadsheet style. |
| **Pipeline Overview** | All projects together: demand and people over the coming months. |
| **Manage** | Resources, projects, roles, change history, users, Excel export and import. |
| **Fortnight PDF** | A printable two-week sheet of each person's work. |
| **Pipeline PDF** | A printable list of current and upcoming projects with their briefs. |

The project you pick on one screen carries over to the others.

---

## 4. Resource Timeline

One row per resource; bars are their allocations, coloured by project.

### Toolbar

- **‹ Prev / Today / Next ›** move the window. The timeline also keeps extending to the right as you scroll.
- **Day / Week / Month** change the zoom.
- **Filters:** project, PM, department, role and resource. They combine.
- **Sort:** by name, or by allocation (most or least first).
- **Weekends** shows or hides Saturday and Sunday.
- **+ Time off, + Leave, + Allocation** create new entries.

### Reading a row

- **Badge:** *Free* (spare capacity), *Full* (at 100%) or *Over n%* (over-allocated) for the window shown.
- **Sparkline:** a small bar per week of that person's total load across all projects. Red means over 100%.
- **Red tint behind bars:** days where the person's allocations add up to more than 100%.
- **Shaded days:** days the person does not work.
- **Leave and time off** appear on the row; click one to edit it.

### Working with bars

| To | Do this |
|---|---|
| Edit an allocation | Click its bar. |
| Move it | Drag the bar left or right. |
| Lengthen or shorten it | Drag either end. |
| Give it to someone else | Drag the bar onto another person's row. |
| Create one | Drag across the blank strip under a person, or use **+ Allocation**. |

### Filtering to a project

When a project is selected, a strip above the rows compares required against allocated for each day
(green where met, red where short). Click a day in the strip to see the breakdown for that date.

---

## 5. Project demand

Everything about one project. Pick the project at the top left.

### Controls

- **All roles** focuses the page on one role.
- **Shift / delay** moves the whole project or inserts a break (see below).
- **History** shows who changed what on this project.
- **Day / Week / Month / Fit width / Fit data** set the timescale.

### The chart

Stacked bars show allocated FTE per day, coloured by role. The black line is what the project requires.
Days shaded pink are under-resourced.

### Required resources

One line per role and task. Each line shows:

- **Role · task**, the most FTE it ever needs, and **covered** or **short n**.
- **Bars** for what the line needs over time, with the names of the people assigned.

| Bar looks | Meaning |
|---|---|
| Solid | Fully assigned. |
| Striped | Partly assigned; the label says how much is unfilled. |
| Pale with a dashed edge | Nobody assigned. |

**Click a line or one of its bars** to edit it:

- A line with **one requirement** opens that requirement: role, task, FTE, start, finish, note, who is
  assigned, an **Assign a resource** picker, History and Delete.
- A line with **several requirements** opens a list of what it is made of (requirements, people, open
  roles). Pick the one to open.
- A line that exists **only on the allocation grid** opens the same requirement dialog, filled in from the
  grid. Saving records it as a requirement.
- Clicking an **assigned person's name** in the dialog opens their allocation.

Changing the role or task of a line that has a single requirement renames the people and open roles on it
too, so they stay assigned.

Other controls on this section:

- **Paste from spreadsheet** adds many requirements at once (see below).
- **Sort by** orders the lines: Role, Task, Start date, End date, FTE, Staffing (short first) or Manual.
- **⋮⋮ handle** at the left of a line: drag it to put lines in your own order. This switches Sort by to
  *Manual (as dragged)* and is saved with the project.
- **+ New required role:** drag across the blank strip at the bottom to add a requirement for those dates.
- **Column edge:** drag the right edge of the "Role · task" header to widen the column; double-click to reset.

### Bulk upload of requirements

**Paste from spreadsheet** takes rows copied from Excel.

- Columns: **Role, Task, FTE, Start Date, End Date, Note.** With a header row they can be in any order,
  and Task and Note are optional.
- Dates may be `01/08/2026`, `1-Aug-26` or `2026-08-01`. FTE may be `1.5` or `50%`.
- Leave the role blank for "any role".
- A role name that is not in the role list is flagged; choose which role it should be before adding.
- **Sample spreadsheet** downloads a template with the right headers.

### Crew schedule

One row per person working on the project, with their bars on this project. Click a name to see
everything that person is allocated to across all projects; click a bar to edit that allocation.

### Shift / delay

- **Shift the whole project** moves every allocation and requirement forward or back by a number of days.
- **Insert a delay / break** pushes everything starting on or after a date later. *Split* frees people
  during the gap; *extend* stretches their bars through it.
- Existing delays are listed so they can be resized or removed.

---

## 6. Allocation grid

One project, one row per person or role, one column per week. Each cell is the **percentage of that
person's time** for the week.

### Toolbar

| Control | What it does |
|---|---|
| **+ Add resource** | Adds a row for a person. |
| **+ Add a role** | Adds an open role: a row you can give hours to before anyone is chosen. |
| **Paste from spreadsheet** | Imports a block of people and weekly percentages; includes a downloadable sample. |
| **◂ Earlier / Today / Later ▸** | Add earlier weeks, jump to this week, add later weeks. Scrolling to the right edge also adds weeks. |
| **↻ Refresh** | Reloads from the database. |
| **Sort by** | Role, Resource name, Task, Start date or Manual, with a button to reverse. |
| **History** | Who changed what on this project. |

### Editing cells

- Click a cell and type, or double-click to edit. Enter moves down, Tab moves right.
- Drag to select a block. **Ctrl+C / Ctrl+V** copy and paste, including to and from Excel.
- **Ctrl+D** fills down, **Ctrl+R** fills right, **Delete** clears.
- Cells over 100 are highlighted.

### The three kinds of row

| Row | What it is | What you can do |
|---|---|---|
| **Person** (green) | Someone allocated to the project. | Edit hours, change their role and task, **×** to take them off. |
| **Open role** (amber, "unfilled") | A role planned on the grid with nobody chosen. | Edit hours, role and task; pick a resource to assign; **×** to delete. |
| **From demand** (blue) | A requirement in Project demand that nobody covers yet. | Pick a resource to assign; **×** to delete the requirement. Hours are changed in Project demand. |

Details:

- **Role / discipline** is the role the person is planned as on this project. A **red outline** round the
  name means it differs from their own discipline. A small **+1** marker means their upcoming time on the
  project is in more than one role; hover to see.
- **Task** is what that role is doing. For a person it applies to their current and upcoming time on the
  project; finished work keeps its old task.
- **Taking a person off (×)** leaves their hours on the grid as an open role, ready for someone else. If
  they have no role, their hours are deleted instead.
- **Assigning** an open role or a from-demand row gives its hours, role and task to that person.
- **⋮⋮ handle:** drag a row to reorder; saved with the project.
- **Column edges:** drag the right edge of the Resource, Role or Task header to resize; double-click to reset.

---

## 7. Pipeline Overview

All projects that are not archived, from the current week onward. Available to Leadership and Managers.

### Header controls

- **Sort by:** Start date, Project number, Project name, End date, or Resources required.
- **Group by:** None, Project manager, Client or Category. Click a group heading to fold it.
- **Fit / − / +:** Fit stretches the months to fill the page; − and + set a fixed width.
- **Today** scrolls to the current month.

### Projects panel

- Each project has a bar from its first to its last planned work.
- A project with nothing ahead shows a note instead of a bar: *No upcoming work · last ended …* or
  *Nothing planned yet*. Archive finished projects (✎) to remove them from the list.
- **Click a project** to expand its lines (role · task) with their bars. Amber means unfilled.
- **Double-click** a project to open it in Project demand. **✎** opens the project's details.
- Future prospects show their confidence, and their demand counts at that percentage.

### Required roles (demand)

Average FTE needed per month.

- **Engineering resources** and **Project resources** are group totals; click to fold the roles beneath.
  Which group a role belongs to is set in Manage → Roles.
- **Unlisted roles** (red) is work tagged with a role name that is not in the role list. It still counts
  in the total. **Fix…** opens a clean-up tool to re-tag it.
- **Total required** is everything.

### Resources and unfilled roles

Average FTE per person per month. Green is committed, red is over one FTE. Below the people:

- **Unfilled roles** by role (amber).
- **Total committed**, **Total unfilled roles** and **Total engineers needed** (the two added together).

The label column's width can be dragged at the right edge of any of the three panel headers.

---

## 8. Manage

### Resources

- Add a person: name, email, role / discipline, department.
- Per person: role / discipline, **working days** (toggle each weekday), email, department, cost rate and
  who they report to.
- **Archive** hides someone from the working screens but keeps their data; restore them from *Archived
  resources*. **Remove** deletes them and their allocations (recoverable from the recycle bin for 30 days).

### Projects

- **Edit** opens the project: job number, name, client / site, category, status, hard deadline, project
  manager, confidence (for future prospects), brief, and charge-out rates.
- **Roster…** sets a work / R&R rotation (see below).
- **Merge…** moves one project's allocations and requirements into another and deletes the duplicate.
- **Archive** hides a finished project; restore it from *Archived projects*.

**Rosters:** build the cycle by ticking working days (for example two weeks on, one week off), add the
people on the project, adjust each person's offset if their cycle starts later, then **Apply roster**.
Their allocation bars on the project become the on-day blocks.

### Roles

The shared list every role dropdown uses.

- **▲▼** set the order roles appear in.
- **Rename** a role; renaming to an existing name merges them. **Merge into…** does the same explicitly.
- **Resource group** (Engineering or Project) decides which total a role counts toward in the Pipeline Overview.
- **Roles in use that aren't in this list** is the clean-up tool for unlisted role names: re-tag each to a
  listed role, to each person's own discipline, or add the name to the list.

### History

Recent changes across the whole app, and the recycle bin. See [section 10](#10-change-history-and-the-recycle-bin).

### Users (Leadership only)

Add a login, set its access level, link it to a resource record, choose extra teams it can see, reset a
password or remove the login.

### Export Excel / Import Excel

At the bottom of the Manage window. See [section 12](#12-excel-export-and-import).

---

## 9. Leave and time off

Both reduce a person's availability and show on the Resource Timeline.

| | **Leave** | **Time off** |
|---|---|---|
| Use for | Planned, formal leave | Short-notice absence |
| Types | Annual Leave, Personal / Carer's Leave, RDO, Leave without Pay, Long Service Leave, Other | Sick, Personal, Appointment, Other |
| Extra fields | Status (Submitted, Approved, Declined), reason | Reason |

Create them with **+ Leave** and **+ Time off** on the Resource Timeline. Click an entry to edit or delete it.
Both can be for part of a day.

---

## 10. Change history and the recycle bin

Every addition, change and deletion is recorded with who made it and when.

### The History button (🕘)

It appears:

- in the allocation, requirement, open role, project, leave and time-off dialogs;
- on each resource, project and role row in Manage;
- on the Allocation grid and Project demand toolbars.

The list is newest first: who, what they did, when, then each item added, changed or deleted with old and
new values. Edits on the allocation grid read week by week, for example *Week of 9 Feb 2026: 60% → 80%*.
Project and resource history includes everything that happened on them; untick the box to see only their
own details.

### Recycle bin

**Manage → History** lists what was deleted in the last 30 days. **Restore** puts an item back with
whatever went with it; a restored project comes back with its allocations, requirements and open roles.
Restore also appears beside a deletion in any History list.

These can be restored: projects, resources, roles, requirements, open roles, allocations, leave and time off.
Hours cleared on the grid can be restored only when that edit removed hours and added none. Merges, role
clean-ups and "take off, leave the role open" are recorded but cannot be restored, because they move data
rather than delete it.

### Retention

History is kept for **30 days**. Older entries are removed automatically.

---

## 11. Printed reports

- **Fortnight PDF:** the next two weeks, one row per person, with their work per day and leave or time off
  blanked out. Use the browser's print dialog and choose *Save as PDF*.
- **Pipeline PDF:** current and upcoming projects on a timeline, followed by each project's brief. The
  brief is entered in the project's Edit dialog.

---

## 12. Excel export and import

Both are at the bottom of **Manage** and are for Leadership only.

**Export Excel** downloads everything as one workbook: the main resourcing sheet plus sheets for leave,
time off, requirements, resources, projects, roles, rates, rosters, delays, open roles and change history.
Use it as a backup or to move data to another machine.

**Import Excel** loads a workbook in the same format. Leave *incl. resource/project/role detail* ticked to
also bring back each person's department, working days and role, project colours and the role list.

> **Import replaces the resources, projects and allocations in the app with what is in the file.** Take an
> export first if you may need to go back.

What travels with an export and import:

- Projects (including whether they are archived), resources (including whether they are active), roles and
  their groups, requirements with tasks, open roles, leave, time off, rosters and delays.
- The last 30 days of change history, re-attached to the imported items.
- Each project's manual row order.

What does not travel: your personal Sort by choices and column widths (these stay in your browser), and
the ability to restore something deleted before the export.

A file exported by an older version lacks some of these columns. Importing one keeps whatever the app
already holds for the missing parts.

---

## 13. How the numbers are worked out

- **Percent and FTE:** an allocation of 60% is 0.6 FTE on each day it covers.
- **A person's load** on a day is the sum of their allocations across all projects. Over 100% is over-allocated.
- **A line's demand** on a day is the larger of its requirements and what the grid holds for it (people plus open roles).
- **Unfilled** is demand minus the people assigned.
- **A role's demand** is the sum of its lines. A different task is a different line, so an Engineer
  requirement for one task is not covered by an Engineer working on another.
- **"Any role" requirements** (role left blank) are met by whatever the grid holds beyond the role-specific needs.
- **Project demand and the Allocation grid** count people at their allocated percentage.
- **The chart at the top of Project demand and the Resource Timeline** also take account of availability:
  a person contributes nothing on a non-working day or a day of leave. The chart can therefore flag a day
  as under-resourced that the Required resources list calls covered.
- **Pipeline Overview** figures are monthly averages: a requirement for half a month shows as about half
  its FTE. The first month counts from the current week only.
- **Future prospects** count at their confidence: a 100% allocation on a 40%-confidence prospect counts as 0.4 FTE.

---

## 14. Things that are remembered

| Remembered | Where | Shared with others |
|---|---|---|
| Manual row order (grid and Project demand) | With the project | Yes |
| Sort by and Group by choices | Your browser | No |
| Column widths | Your browser | No |
| Folded groups in the Pipeline Overview | Your browser | No |

---

## 15. Troubleshooting

| Problem | Likely cause and fix |
|---|---|
| I can't edit anything. | Your access level is Supervisor or Employee, which are view only. Ask Leadership to change it. |
| A project is missing from the screens. | It is archived. Restore it in Manage → Projects → Archived projects. |
| A person is missing. | They are archived. Restore them in Manage → Resources → Archived resources. |
| A requirement shows "short" although someone is on the project. | That person is in a different role, or on a different task, from the requirement. Check the Role and Task columns on the Allocation grid. |
| A name has a red outline on the grid. | They are planned in a role that is not their own discipline. This is a flag, not an error. |
| "Unlisted roles" appears in the Pipeline Overview. | Some work uses a role name that is not in the role list. Use **Fix…** to re-tag it. |
| I deleted something by mistake. | Manage → History → Recycle bin → Restore, within 30 days. |
| The History list is empty. | Nothing was changed on that item in the last 30 days. |
| After an import, things I had archived are back. | The file came from an older version that did not record archiving. Archive them again, then take a fresh export. |
| My columns or sort order are different on another computer. | Those settings are kept per browser. |

---

## 16. Glossary

- **Allocation:** a person's time on a project, as a percentage between two dates.
- **Archive:** hide a project or person without deleting anything.
- **Category:** the group a project belongs to, such as Current Projects or Future Prospects.
- **Confidence:** how likely a future prospect is to go ahead, from 0 to 100%.
- **Covered:** a line whose demand is fully assigned.
- **Demand:** what a line, role or project needs, in FTE.
- **From demand row:** a requirement nobody covers yet, shown on the Allocation grid.
- **FTE:** full-time equivalent.
- **Line:** a role doing a task on a project.
- **Open role:** a role planned on the grid with hours but nobody assigned.
- **Requirement:** a need for a role over dates, entered in Project demand.
- **Resource group:** Engineering or Project; set per role.
- **Short / unfilled:** demand that nobody is assigned to.
- **Unlisted role:** a role name in use that is not in the managed role list.
