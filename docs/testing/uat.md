# User acceptance script — ChannelSync for agency staff

A task-based acceptance run for the people who use ChannelSync day to day: account
managers, analysts and agency owners. It checks that the workspace supports the
work, not that any particular screen is built a certain way. Run it before a
release that changes the dashboard, alerts, client access or syncing.

Each task states what the person is trying to do, how to do it, and what "done"
looks like. Record the result and how long it took in the results table at the end.

## Before you start

- [ ] A workspace with the demo data (or a staging copy) is running: **Admin**
      `admin@example.com` / `admin1234`, **Account manager** `user@example.com` /
      `user1234` (see [RUN.md](../../RUN.md#7-demo-logins)).
- [ ] You know the agency's current alert thresholds (Alerts → Rules). The demo
      workspace uses a 2.0x MER floor, a 20% MER drop and a $35 CPA ceiling.
- [ ] A second person or a second browser profile is available for the access task.
- [ ] Note the start time. Record each task's duration; the timings are the point.

### Roles used

| Role | Demo account | What they should be able to do |
| --- | --- | --- |
| Agency owner / admin | `admin@example.com` | Everything, including Connections, Members and Developer |
| Account manager (analyst) | `user@example.com` | Read the clients assigned to them; no admin screens |

---

## Task 1 — Find the underperforming client

**Goal.** Start the working day and find which client needs attention first,
without opening each client in turn.

1. Sign in as the agency owner.
2. Stay on **Overview**, leave the range at **30D**.
3. Read the **Investigate next** list at the top.
4. Open the first client it names.

**Success criteria**

- [ ] The overview names the clients that need attention, most urgent first.
- [ ] Each entry says what flagged it (for example "MER 1.7x is below the 2.0x
      floor") and what to check next.
- [ ] The portfolio table below shows every client, with MER, CPA, spend and
      revenue for the same period.
- [ ] Opening the client shows the same figures the overview quoted.
- [ ] You did not have to open more than one client to decide where to start.

**Target time:** under 2 minutes from sign-in to an informed decision.

**Notes / friction observed:**

---

## Task 2 — Explain what an alert means

**Goal.** Explain an alert to a colleague or a client without guessing.

1. From the main navigation open **Alerts**.
2. Find the **Active alerts** feed and pick the client flagged as needing attention.
3. Read the alert text aloud to the person next to you.
4. Use the **Rules** panel to check which threshold it crossed.
5. Follow the client link to confirm the reason on the client page.

**Success criteria**

- [ ] Each alert names the metric, the value and the threshold it crossed (for
      example "MER below floor · 1.68x vs 2.0x floor").
- [ ] The alert is grouped under the client it belongs to.
- [ ] The Rules panel says which clients are breaching that rule right now.
- [ ] The client page repeats the same reason in the same words.
- [ ] A colleague reading only the alert would understand what happened and how
      far outside the target the client is.

**Target time:** under 90 seconds.

**Notes / friction observed:**

---

## Task 3 — Restrict an analyst to two clients

**Goal.** Give an account manager access to exactly the clients they work on, and
confirm nothing else is reachable.

1. Sign in as the agency owner.
2. Open **Developer → Access & roles**.
3. Find the account manager in the client membership controls.
4. Assign exactly two clients; revoke any others.
5. Sign out, then sign in as the account manager.
6. Check the overview, the clients list and the client URLs.
7. Try to open an unassigned client by editing the URL, and try the admin-only
   **Settings → Members** page.

**Success criteria**

- [ ] The analyst's overview lists only the two assigned clients.
- [ ] The clients list shows only those two.
- [ ] An unassigned client's URL reports "Client not found" and offers a way back.
- [ ] The analyst sees no **Developer** entry in the sidebar.
- [ ] **Settings → Meta app** and **Settings → Members** do not open; the analyst
      lands on a settings page they are allowed to see.
- [ ] The owner, signing back in, still sees the whole portfolio.

**Target time:** under 4 minutes including both sign-ins.

**Notes / friction observed:**

---

## Task 4 — Trigger a refresh and trust the numbers

**Goal.** Pull the latest numbers for one client and confirm the dashboard did not
double-count anything.

1. Sign in as the agency owner and open a client.
2. Open the **Ads** tab.
3. Note the spend figure and the first row of the **Daily totals** table.
4. Press **Sync to metrics** and read the confirmation.
5. Press it a second time.
6. Compare the figures with what you noted in step 3.

**Success criteria**

- [ ] The sync reports what it imported, in plain words.
- [ ] The figures shown before and after the second sync are identical.
- [ ] The daily table does not grow a duplicate row for the same day.
- [ ] If the sync fails, the message says so and the previous numbers stay on
      screen rather than disappearing.

**Target time:** under 3 minutes.

**Notes / friction observed:**

---

## Task 5 — Compare a client against the portfolio

**Goal.** See whether a client's problem is specific to them or shared across the
portfolio.

1. Open **Trends**.
2. Look at the whole portfolio for **30D**, then for **90D**.
3. Switch to a single client and compare the same two windows.
4. Note which client is pulling the portfolio average down.

**Success criteria**

- [ ] The portfolio and single-client views use the same metrics and windows, so
      the comparison is like for like.
- [ ] Changing the window is obvious and does not require reloading the page.
- [ ] The client that needs attention is identifiable from the comparison alone.

**Target time:** under 2 minutes.

**Notes / friction observed:**

---

## Task 6 — Explain a past change using notes

**Goal.** Answer "why did revenue move that week?" with recorded context.

1. Open a client and go to the **Notes** tab.
2. Find the promotion or site test recorded around the change.
3. Add a note for this week's activity, with a date range and a result.

**Success criteria**

- [ ] Existing notes are readable with their dates, type and result.
- [ ] A new note saves and appears immediately.
- [ ] The note is visible on the client's overview as recent context.
- [ ] Someone reading the note later would understand what changed and when.

**Target time:** under 3 minutes.

**Notes / friction observed:**

---

## Task 7 — Check the workspace is safe to leave

**Goal.** Sign out cleanly and confirm the session does not linger.

1. Sign in as the agency owner in a normal browser window.
2. Sign out from the sidebar.
3. Press the browser's back button, then try to open a client URL directly.

**Success criteria**

- [ ] Signing out returns to the sign-in screen.
- [ ] Back and direct navigation both land on the sign-in screen, not on data.
- [ ] Signing back in returns to the workspace without stale data from the
      previous session.

**Target time:** under 1 minute.

**Notes / friction observed:**

---

## Results table

Fill one row per run. Use a fresh row for each round of testing and add rows for
each participant if several people run the script.

| Run date | Participant (role) | Task | Pass / Fail | Time | Friction or defect observed | Ticket |
| --- | --- | --- | --- | --- | --- | --- |
|  | Owner | 1. Find the underperforming client |  |  |  |  |
|  | Owner | 2. Explain an alert |  |  |  |  |
|  | Owner | 3. Restrict an analyst to two clients |  |  |  |  |
|  | Analyst | 3. Restricted view confirmed |  |  |  |  |
|  | Owner | 4. Sync and trust the numbers |  |  |  |  |
|  | Owner | 5. Compare against the portfolio |  |  |  |  |
|  | Owner | 6. Explain a past change |  |  |  |  |
|  | Owner | 7. Safe to leave |  |  |  |  |

### Sign-off

- [ ] Every task passed, or every failure has a ticket and a known workaround.
- [ ] No task took more than twice its target time without an explanation.
- [ ] Nothing in the run required access the role should not have.
- [ ] The release is accepted / rejected (circle one).

| Name | Role | Date | Signature |
| --- | --- | --- | --- |
|  |  |  |  |

### Reporting a failure

Record the task, what you did, what you expected and what happened, then attach a
screenshot. For a data problem, note the client, the date range and the figures
you saw. Add the ticket number to the results table so the next run can check it.
