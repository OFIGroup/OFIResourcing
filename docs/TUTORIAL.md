# OFI Engineering Resourcing — Tutorial

**Covers version 2.8 · last updated 10 December 2026**

This tutorial takes you through the everyday jobs in the order you are likely to meet them. Each lesson
takes a few minutes. For the detail behind any screen, see the [Help manual](HELP.md).

You need an access level of **Manager** or **Leadership / HR** to make changes. Supervisors and Employees
can look at the Resource Timeline, Project demand and Allocation grid but cannot change anything, so only
Lesson 1 applies to them.

## Lessons

1. [Find your way around](#lesson-1-find-your-way-around)
2. [Set up a role, a person and a project](#lesson-2-set-up-a-role-a-person-and-a-project)
3. [Say what a project needs](#lesson-3-say-what-a-project-needs)
4. [Assign people to that need](#lesson-4-assign-people-to-that-need)
5. [Plan week by week on the Allocation grid](#lesson-5-plan-week-by-week-on-the-allocation-grid)
6. [Plan a role before you know who will fill it](#lesson-6-plan-a-role-before-you-know-who-will-fill-it)
7. [Check nobody is overloaded](#lesson-7-check-nobody-is-overloaded)
8. [Record leave and time off](#lesson-8-record-leave-and-time-off)
9. [Review the pipeline](#lesson-9-review-the-pipeline)
10. [Move or delay a project](#lesson-10-move-or-delay-a-project)
11. [See who changed what, and undo a deletion](#lesson-11-see-who-changed-what-and-undo-a-deletion)
12. [Arrange the screens to suit you](#lesson-12-arrange-the-screens-to-suit-you)
13. [Print, back up and tidy up](#lesson-13-print-back-up-and-tidy-up)

Throughout, the example is a made-up job: **9001 · Example Switchroom**, running February to April 2027.

---

## Lesson 1: Find your way around

1. Sign in. The top bar shows the screens (the Pipeline Overview appears for Managers and Leadership only).
2. Click each in turn:
   - **Resource Timeline** — every person as a row, with their work as coloured bars.
   - **Project demand** — one project: what it needs and who covers it.
   - **Allocation grid** — one project as a spreadsheet of percentages per week.
   - **Pipeline Overview** — every project and the people needed over the coming months.
3. On the Resource Timeline, try **Day**, **Week** and **Month**, then **Today**.
4. Pick a project in the *All projects* filter to show only the people on it, then choose *All projects* again to clear the filter.

The project you choose on one screen stays selected when you move to another.

---

## Lesson 2: Set up a role, a person and a project

Everything is set up in **Manage**.

### Check the role exists

1. Click **Manage → Roles**.
2. Look for the role you need, for example *Senior Engineer*. If it is missing, type it in the box at the
   bottom and click **Add role**.
3. Set its group to **Engineering** or **Project**. This decides which total it counts toward in the Pipeline Overview.

### Add a person

1. Click **Resources**.
2. At the bottom, enter a name and email, choose their role / discipline, and click **Add resource**.
3. In their row, toggle the weekdays they work if they are part time.

### Add a project

1. Click **Projects**.
2. At the bottom, enter the job number (**9001**), the name (**Example Switchroom**), a category and the project manager, then **Add project**.
3. Click **Edit** on its row to add the client, a hard deadline and a brief.
4. Click **Done**.

---

## Lesson 3: Say what a project needs

You tell the app what a project needs before deciding who does it.

1. Click **Project demand** and choose **9001 · Example Switchroom**.
2. In **Required resources**, find the strip labelled **+ New required role**. Drag across it from roughly
   the start date to the end date.
3. A dialog opens. Fill it in:
   - **Role:** Senior Engineer
   - **FTE required:** 0.5
   - **Task:** Drawing reviews
   - **Start / Finish:** 1 February 2027 to 30 April 2027
4. Click **Save**.

A line appears: *Senior Engineer · Drawing reviews — 0.5 FTE — short 0.5*. The bar is pale with a dashed
edge because nobody is assigned.

### Add several at once

1. Click **Paste from spreadsheet**.
2. Click **Sample spreadsheet** to download a template, fill it in with one row per requirement, then copy the rows.
3. Paste them into the box. The preview shows what will be added and flags anything that needs fixing.
4. If a role name is not in the role list, choose the right one from the dropdown that appears.
5. Click **Add requirements**.

---

## Lesson 4: Assign people to that need

1. Still in Project demand, click the *Senior Engineer · Drawing reviews* line.
2. Under **Assign a resource**, open the picker. People whose own discipline matches are listed first, each
   with how much time they have free over those dates.
3. Pick someone, set the percentage (50 for half time), and click **Assign**.
4. The dialog now shows them under **Assigned**, and the status reads *covered*. Close it.

The bar turns solid and shows the person's name. If you had assigned only 30%, the bar would be striped
and read *0.2 unfilled*.

To change or remove an assignment, click the line, then click the person's name. That opens their
allocation, where you can change the percentage or dates, or delete it.

---

## Lesson 5: Plan week by week on the Allocation grid

The grid is the quickest way to shape someone's time week by week.

1. Click **Allocation grid**. The project is already selected. The person you assigned is there with 50 in each week.
2. Click **Today** to jump to the current week, or scroll to February 2027.
3. Click a cell and type a new figure, for example **80**, then press Enter.
4. To put one figure into several weeks, click the cell and press **Ctrl+C**, drag across the weeks you
   want, and press **Ctrl+V**.
5. Select a filled cell and the cells to its right, then press **Ctrl+R** to fill right.
6. Press **Delete** on a selection to clear it.

### Add another person

1. Open **+ Add resource** and choose someone. They get a row.
2. Set their **Role / discipline** and type a **Task**.
3. Type their percentages.

Go back to **Project demand**. The new person's work is there as its own line if the role or task differs,
or merged into an existing line if they match. It makes no difference which screen you used.

### Bring in a block from Excel

**Paste from spreadsheet** on the grid toolbar takes a table of names and weekly percentages. Download its
sample first to see the layout.

---

## Lesson 6: Plan a role before you know who will fill it

Often you know you need an Engineer for six weeks, but not who.

1. On the **Allocation grid**, open **+ Add a role** and choose **Engineer**. An amber row appears, marked *unfilled*.
2. Type the percentages for the weeks it is needed, for example **100** for six weeks.
3. Optionally type a **Task**.

The role now counts as demand everywhere. In **Project demand** it is a line reading *short 1*. In the
**Pipeline Overview** it appears under *unfilled roles*.

When you know who it is, open the dropdown at the left of the amber row and pick them. The hours, role
and task become theirs.

To take someone off but keep the need, click **×** on their row. Their hours stay as an open role.

---

## Lesson 7: Check nobody is overloaded

1. Click **Resource Timeline**.
2. Set **Sort** to *Allocation ↓ (most first)*.
3. Look for **Over** badges and red-tinted days. These people are booked beyond 100%.
4. Fix it in whichever way suits:
   - Drag the end of a bar to shorten it.
   - Drag a bar onto another person's row to hand it over.
   - Click a bar and lower its percentage.

To see whether one project is short of people, choose it in the project filter. The strip above the rows
turns red on days where it is under-resourced. Click a day for the breakdown.

---

## Lesson 8: Record leave and time off

1. On the **Resource Timeline**, click **+ Leave**.
2. Choose the person, the type (for example Annual Leave), the dates and the status, then **Save**.
3. For a short-notice absence, use **+ Time off** instead and choose Sick, Personal or Appointment.

Both appear on the person's row and reduce what they can cover on those days. Click an entry to change or delete it.

---

## Lesson 9: Review the pipeline

1. Click **Pipeline Overview**. It shows from this week onward.
2. In the **Projects** panel, set **Sort by** to *End date*, then to *Resources required*.
3. Set **Group by** to *Client*. Click a client's heading to fold its projects away. Set it back to *None*.
4. Click a project's name. It expands to show its lines; amber bars are unfilled.
5. Look at **Required roles (demand)**:
   - *Engineering resources* and *Project resources* are the two headline totals per month.
   - Click either to fold or unfold the roles beneath it.
6. Look at **Resources + unfilled roles**. Red cells are people over one FTE that month. The bottom rows
   total what is committed, what is unfilled, and the two together.
7. Double-click a project to jump to it in Project demand.

If a red **Unlisted roles** row appears, click **Fix…**. For each name, choose a listed role, or *Each
person's own discipline*, and apply.

---

## Lesson 10: Move or delay a project

1. In **Project demand**, with the project selected, click **Shift / delay**.
2. To move the whole job, enter a number of days and click **Forward →** or **← Back**.
3. To insert a break, enter the date it starts and the number of days, choose **split** (people are free
   during the gap) or **extend** (their bars stretch through it), and click **Add**.
4. Existing delays are listed underneath, where you can resize or remove them.

---

## Lesson 11: See who changed what, and undo a deletion

1. Open any item's dialog and click **🕘 History**. You see each change with who made it and when.
2. On the **Allocation grid** or **Project demand** toolbar, click **History** for everything that happened on the project.
3. Now delete something small, such as the requirement from Lesson 3: click its line, then **Delete**, and confirm.
4. Click **Manage → History**. The deleted requirement is at the top of the **Recycle bin**.
5. Click **Restore**. It is back.

History and the recycle bin both go back 30 days.

---

## Lesson 12: Arrange the screens to suit you

### Sort rows

On the **Allocation grid** and in **Project demand**, use **Sort by**. The arrow button reverses the order.

### Put rows in your own order

1. Find the **⋮⋮** handle at the left of a row.
2. Drag it up or down. A gold line shows where the row will land.
3. Sort by switches to *Manual (as dragged)*. This order is saved with the project, so everyone sees it.

### Widen a column

Drag the right edge of a column header, for example *Task* on the grid or *Role · task* in Project demand.
Double-click the edge to reset it. The Pipeline Overview's label column works the same way.

---

## Lesson 13: Print, back up and tidy up

### Print

- **Fortnight PDF** gives a two-week sheet of everyone's work. Choose *Save as PDF* in the print dialog.
- **Pipeline PDF** gives the project timeline and briefs.

### Back up or move the data (Leadership)

1. Click **Manage**, then **Export Excel** at the bottom. Keep the file somewhere safe.
2. To load a file, click **Import Excel**.

> Import **replaces** the resources, projects and allocations in the app with the file's. Export first.

### Archive what is finished

1. In **Manage → Projects**, click **Archive** on a completed project. It leaves the working screens but nothing is deleted.
2. To bring it back, open *Archived projects* and click **Restore**.

Archiving finished projects keeps the Pipeline Overview's list of projects "with nothing planned" down to
the ones that need attention.

---

## Where next

- The [Help manual](HELP.md) explains every control and how the figures are calculated.
- Its [Troubleshooting](HELP.md#15-troubleshooting) table covers the questions that come up most often.
