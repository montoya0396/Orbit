# Orbit

What the product contains and the rules it follows. Vocabulary: [`CONTEXT.md`](../CONTEXT.md). Physical schema: [`docs/data-model.md`](./data-model.md), with [`lib/db/schema.ts`](../lib/db/schema.ts) as the source of truth.

## 1. Product

Orbit is a household-first coordination app for day-to-day to-dos and recurring monthly obligations. Solo use works through a Personal Space. Sharing is part of the product.

The marketing page at `/` is shown to guests and to verified sessions. Neither is redirected into a Space automatically. A verified call to action opens that person's entry Space on Upcoming.

Inside a Space the nav order is **Upcoming, Daily, Monthlies, then custom Sections**. There is no Shared tab. The sidebar lists Spaces, with **View all** opening the directory at `/spaces/all`. The directory Home link opens the entry Space on Upcoming.

## 2. Stack

| Layer | Choice |
| ----- | ------ |
| App | Next.js App Router, TypeScript, React |
| UI | Orbit tokens (CSS variables / Tailwind) |
| Auth | Better Auth: email/password, Google, and Microsoft |
| DB | PostgreSQL + Drizzle (`DATABASE_URL`) |
| Email | Resend |
| Jobs | Inngest |
| Model calls | Vercel AI SDK (`ai`) through the Vercel AI Gateway |
| Host | Vercel |

The web UI calls Server Actions. `/api/v1` Route Handlers are the HTTP API for the same domain services. Both validate with Zod. API auth is the Better Auth session. `GET /api/health` is the unauthenticated readiness check used by deploy; it is not part of `/api/v1`.

```mermaid
flowchart TB
  Web[Next.js_web] --> SA[Server_Actions]
  Web --> RH[Route_Handlers_api_v1]
  SA --> Domain[lib_services]
  RH --> Domain
  Domain --> DB[(PostgreSQL_Drizzle)]
  Inngest --> Domain
  Domain --> Resend[Resend]
```

- **`/api/v1`** covers spaces, sections, tasks, monthlies, notes, members, invites, and reminder preferences.
  - Invites: `GET /api/v1/spaces/{spaceId}/invites` lists pending Invites for the Owner; `POST /api/v1/spaces/{spaceId}/invites` creates one; `POST /api/v1/invites/{inviteId}/resend` refreshes expiry; `POST /api/v1/invites/accept` accepts with the bearer token. Owner cancellation is the `cancelInvite` Server Action, which deletes a pending or expired Invite. The old link shows Invite unavailable. There is no cancel REST route.
- **Server Actions** are the web's path for the same services. Task due dates, Monthly body, and content delete use the existing Server Actions and the existing Monthly REST handlers. Web Task move uses a Server Action. REST already has `POST /api/v1/spaces/{spaceId}/tasks/{taskId}/move`, and there is not a second move route. Activity reads are Server Actions. There is no Activity REST read route.

Environment variables are listed in [`.env.example`](../.env.example).

## 3. Accounts

- Sign up and sign in use email and password, Google, or Microsoft.
- An email/password user verifies their email before using Spaces. OAuth counts as verified. Until then the session is sent to `/verify-email`.
- New email/password passwords must be at least 8 characters and include an uppercase letter, a digit, and a special character. Composition is enforced on sign-up, reset, and change.
- Password reset and a signed-in password change are both supported. Mail goes through Resend.
- The signed-in shell requires a session. The user can sign out.

## 4. Spaces and membership

- A verified user receives a Personal Space named Personal, with Daily and Monthlies, when their session is created (sign-in, OAuth, or auto sign-in after verification), even when they already belong to a Space. Their own Personal Space is listed first. Another person's Personal Space stays in creation order.
- Its timezone is the IANA zone recorded in the browser at creation, or UTC when that zone is missing. A later request does not rewrite it. The Owner can change the timezone later.
- The Personal Space cannot be renamed, deleted, or transferred. The creator remains Owner and therefore cannot leave it. Other Members can still be invited and can leave.
- A user may create more Spaces. The creator is the Owner. Each new Space starts with Daily and Monthlies.
- **Active Space**: one at a time. Upcoming, Daily, Monthlies, and custom Sections all show that Space.
- Roles are Space-wide: **owner**, **editor**, or **read-only**. A Space has a single Owner.
- **Read-only** can view and cannot complete, undo, reopen, create, edit, or delete content, and cannot change membership.
- **Editor** can change content and custom Sections, including permanent delete after one confirmation. An Editor cannot change membership.
- **Owner** can invite, change roles, remove Members, and, on a non-Personal Space, transfer ownership, rename, delete, or change settings.
- Every Member, including Read-only, can update their own Reminder preference for that Space.
- **Invite**: email and role. The default role is read-only. An Invite cannot grant Owner. It expires after 7 days. The Owner can list, resend, and cancel. Cancel deletes the row, and the old link shows Invite unavailable. One pending Invite exists per email per Space. Accepting creates the Member. Until then the Invite is not a Member. Create and resend Invite emails are capped at 10 per Owner per hour.
- An Owner who leaves a Space that still has Members must transfer ownership first. The former Owner becomes an Editor. A non-Personal Space with only the Owner is deleted instead of left without an Owner. A user cannot delete or leave their last remaining Space.
- A Task or Monthly may have an **Assignee**. Any Member of that Space can be assigned, including a Read-only Member. Assignment is not edit permission.

## 5. Content

**Daily and Monthlies are separate domains.** Moving, completing, or editing a row does not turn a Task into a Monthly or the reverse. The wrong kind is deleted and created again.

| Concept | Rules |
| ------- | ----- |
| **Daily** | System Section. Tasks only. Cannot be renamed, deleted, or retyped. |
| **Monthlies** | System Section. Monthlies only. Cannot be renamed, deleted, or retyped. |
| **Task** | Lives in Daily or in a custom `tasks` or `mixed` Section. Optional one-shot due date: set, change, or clear. A past date stays valid. Completion keeps the date. No monthly recurrence. May move among Daily and custom task or mixed Sections. Completing a Task leaves it complete until someone reopens or deletes it. The short undo toast can reopen it. Daily and custom Sections keep the checkbox; Upcoming uses Done. Show-completed can still reopen a Task, with no time limit. Completed Tasks are hidden until show-completed is on. |
| **Monthly** | Lives only in Monthlies, in the `monthly` table. Due day of the month. Completing one finishes the current period and advances to the next month. Any Editor or Owner may undo that completion for 8 seconds from the same short toast, including a completion another Member just made, restoring the previous due date and the previous completion record, only when the Monthly has not moved on (its due date is still the one that completion just advanced to). A day that does not exist in a month clamps to that month's last day. Optional plain-text Description, stored as `body` and defaulting to `""`. The Description is shown in Monthlies only, not in Upcoming or Reminder emails. |
| **Note** | Lives in a `notes` or `mixed` Section. Title and plain-text body. Many Notes per Section. No assignee, reminder, or completion. |
| **Custom Section** | Kind is `tasks`, `notes`, or `mixed`. An Editor or Owner can create, rename, reorder, and delete them. System Sections stay above custom Sections and are not reordered with them. |
| **Upcoming** | Aggregate view of Monthlies by next due date and Tasks that have a due date, across Sections in the Active Space. Not a Section. An Editor or Owner may complete a row (one-way Done). Any Member may jump to the row's source Section. A read-only Viewer does not get Done controls. A completed Task leaves Upcoming. A completed Monthly stays and shows its new due date. Nothing is added into Upcoming. The row has no edit, delete, move, or History. Title, due, and assignee stay on Daily, Monthlies, or the custom Section. Quick-add stays off. Compose stays hidden. Overdue and Today are marked urgent. |

Quick-add targets the Section the user is in. Upcoming has no quick-add, and Compose stays hidden. A complete writes immediately. The short undo toast can reverse that write. The toast dismisses after 8 seconds. The write is not delayed until the toast expires. Undo is not a general reopen of past periods and not a history browser.

Task, Note, and Monthly titles are at most 200 characters. Note and Monthly bodies are at most 8000. Space and Section names are at most 80. Over-limit input is rejected.

Editor and Owner can permanently delete Tasks (including completed Tasks), Monthlies, and Notes after one confirmation. Read-only Viewers do not see delete controls.

### Activity

A mutation of a Task, Monthly, Note, or custom Section appends Activity in the same transaction as the change. Domain services write it; Server Actions and Route Handlers do not. Every Member can read it, including Read-only. Read-only Members still cannot mutate. A Monthly completion stores the period that was completed and the previous completion fields (`nextDueOn`, `lastCompletedAt`, `lastCompletedBy`) on the shipped `activity` table. The 8-second Monthly undo restores the previous due date and the previous completion record from that completion row and sets `activity.undone_at` so it cannot be undone again. Reopening a Task sets `activity.undone_at` on that Task's standing completion rows in the same transaction and does not append a `reopened` row, matching Monthly undo. `details` stays insert-only. If a Reminder for the advanced month was sent at or after that completion, undo deletes that `notification_log` row and leaves the completed month's row. That restore is not a history browser of earlier periods. Activity is not a nav item. The Space-wide control is labeled Activity. A Task or Monthly row in Daily, Monthlies, or a custom Section labels that entity's Activity as History.

There is no `source` column. Actions and REST are both the Member, so the service has no meaningful origin to store. There is no retention delete. Pagination bounds reads. A prune must keep Monthly `completed` rows, because those rows hold the period and the previous completion fields. Web reads are Server Actions. There is no Activity REST read route.

## 6. Reminders

- Channel is email, through Resend. The runner is one hourly Inngest cron.
- **Monthly**: N days before the due date. The default is 3. Each Member sets N for themselves in that Space, from 0 through 30, and can turn email off.
- **Tasks**: one nudge for an incomplete Task in Daily or a custom Section that is due today or up to 3 days overdue.
- The recipient is the Assignee when that person is still a Member of the Space. Otherwise the recipient is the Owner. A Member who has turned email off is not mailed.
- Sends are idempotent through `notification_log`. A retry does not send a second email.
- The same mailer sends Invite email, address verification, and password reset.

## 7. Data model

The logical rows are below. Columns, keys, and delete behavior are in [`docs/data-model.md`](./data-model.md). Better Auth adds `user`, `session`, `account`, `verification`, and `rate_limit`.

- `space`: name, timezone, whether it is the Personal Space.
- `space_member`: user, Space, role.
- `invite`: Space, email, role, `token_digest` (SHA-256 of the bearer; the raw bearer is never stored), expiry.
- `section`: Space, name, kind (`daily`, `monthlies`, `tasks`, `notes`, or `mixed`), whether it is a system Section, order.
- `task`: a Task in Daily or a custom tasks or mixed Section. A Task cannot be stored in Monthlies.
- `monthly`: a Monthly in a Monthlies Section. A Monthly cannot be stored anywhere else.
- `note`: a Note in a notes or mixed Section. Title and plain-text body.
- `notification_preference`: user, Space, days before, email on or off.
- `notification_log`: one row per send, keyed so a retry cannot double-send.
- `activity`: who did what to a Task, Monthly, Note, or Section. The row survives deletion of that entity (`entity_id` is not a foreign key). `period` is a date and is set only for Monthly completion. `details` stays insert-only. `undone_at` is null until Monthly undo or Task reopen marks that completion.
- `morning_brief_preference`: one row per user, off until they turn the Morning brief on. The row stores the chosen hour and the IANA timezone captured from the browser at that moment. Turning it off keeps the hour and timezone. Deleting the user deletes the row. Deleting a Space does not.
- `morning_brief_send`: one row per user per calendar date in that saved timezone. It records whether the model was given up on, a short reason when it was, and whether the email was accepted. It does not store the prompt, the raw error, or the email text. Rows written before the reason column have no reason.

## 8. Morning brief

- An optional daily email to one person about every Space they belong to. It is not a Reminder. The switch is on the spaces directory and stays off until they turn it on. Turning it on asks for an hour. The timezone is the browser timezone at that moment, and it is shown in the hour dialog. They can change the hour later. Turning it off keeps the hour and timezone. A Read-only Member may turn it on. There is no per-Space switch and no Owner approval.
- One email a day, at the chosen hour in that saved timezone. If that hour is missed, a later hour on that same local day sends it. Each Space uses its own timezone for what today means.
- Each Space has three lists, in order: Due (overdue and today), Upcoming (the next 3 days), Completed (the previous 3 days). Completed items are titles only, finished by anyone in the Space. A completion that was undone (Monthly undo or Task reopen) is omitted, so Done/Undo cycles do not repeat the same row. Notes and Monthly descriptions are omitted. A Space with no rows is omitted. If every Space is empty, no email is sent and no model is called. The email puts each item on its own row, with the group name, the title, and the date. A Due item on that Space's today is labeled Today. The model message, when there is one, sits under Morning brief.
- The model writes one short message at the top. It invites the person to keep organizing their Tasks and Monthlies, and it says so when something is due today. When items are overdue, Orbit passes one fact: how many, and how many days the oldest has been overdue. The model may mention that fact. It does not invent a habit, and it does not tell the person to log in more often. Orbit writes the lists.
- The call uses `generateText` in the Vercel AI SDK, model `nvidia/nemotron-3.5-lightning-free`, through the Vercel AI Gateway. The prompt is not used for training. At most 3 tries. Each try stops after 8 seconds. If all 3 fail, the email still goes out with the lists and no message, and the model is not called again that day.
- The prompt and the email text are not stored. A marker records that this person already received that local day's brief, so a later run does not send a second one.
- Nothing to report writes no send row, so a later hour can still send. When every model try fails, `model_skipped` and a short `model_skip_reason` (`timeout`, `empty`, `rejected`, or `rejected` plus an HTTP status) are committed before the mailer runs and stay set if the mailer throws; a later hour then sends the lists without calling the model. The server log for a rejected model names the model, the gateway error type when there is one, and a short gateway message when that message does not repeat the prompt. The stored model_skip_reason stays the short code. A message the model did return is not stored, so if the mailer throws on that path, `sent_at` stays null and a later hour may call the model again. `sent_at` is set when the mailer returns, including when it skips because Resend is unset outside production.
- The job is its own hourly Inngest function. It does not run inside Reminder sending.
- On Upcoming, Overdue and Today are marked urgent for every Member, whether or not the Morning brief is on.
