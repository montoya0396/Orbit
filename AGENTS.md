# Orbit

Household-first coordination app for day-to-day to-dos and recurring monthly obligations, with optional personal Spaces.

## Where truth lives

- Vocabulary is [CONTEXT.md](./CONTEXT.md): Space, Task, Monthly, Note, Active Space, Reminder, Morning brief, Activity, Invite. Do not invent synonyms.
- Behavior is [docs/spec.md](./docs/spec.md). Read it before changing domain behavior. Do not restate it here.

## Where code goes

- Domain logic lives in `lib/services`.
- Server Actions are thin wrappers with no business logic. Use `defineAction` from `lib/actions/framework.ts`.
- Do not invent a second path for a flow that already has one. The spec says which surface to use.
- Morning brief model text is `writeMorningBriefMessage` in `lib/ai/morning-brief.ts` (Vercel AI Gateway, `AI_GATEWAY_API_KEY`). The email is `morningBriefEmail` and `sendMorningBriefEmail` in `lib/email/templates/morning-brief.ts`. Do not put those in `lib/services`: the authorization contract classifies every exported async function there.
- Hourly Morning brief sending is `listEnabledMorningBriefUserIds` and `deliverMorningBrief` in `lib/services/morning-brief/delivery.ts`, called from `sendMorningBriefs` in `lib/inngest/send-morning-briefs.ts`. The saved-timezone hour is `hourInTimeZone` in `lib/calendar-date.ts`.
- The Personal Space is created by `ensurePersonalSpace` in Better Auth's `databaseHooks.session.create.before` in `lib/auth/config.ts`. Pages, the sidebar, and the Spaces API only list.
- Shared Google font setups live in `lib/fonts.ts`. Apply `fontVariables` on `<html>`. Do not add a second `next/font` config.
- App type roles: `font-serif` is primary text (the body default), `font-mono` is secondary text, and `font-sans` (PT Sans) is clickables only. Add `font-sans` on shared controls so callers inherit it. Kind lines and dates that already use `font-mono` stay mono. Landing uses the same roles: `--landing-font-display` and `--landing-font-body` are IBM Plex Serif, `--landing-font-mono` stays Plex Mono, and `.cta` plus `.back a` use `--landing-font-sans` (PT Sans). Cap display weights at 700. PT Sans is loaded at 400 and 700 only - use `font-normal` or `font-bold` on clickables, not medium/semibold. Email clients ignore those variables, so `EMAIL_FONT_SERIF` and `EMAIL_FONT_SANS` in `lib/email/templates/layout.ts` are the named stacks. Set PT Sans on action links explicitly at weight 700.

## Schema

Edit `lib/db/schema.ts`, run `npm run db:generate`, and commit the migration. In the same change, update `docs/data-model.md` so the map, columns, constraints, and delete behaviour match the schema. Migrations must stay compatible with the version still in production (add only; drop/rename later). Do not run `npm run db:migrate` against production unless the user asks.

## Deploy

CI gates production: the `deploy` job on `main`/`master` runs only after lint, typecheck, build, test, and e2e pass. It runs `vercel deploy --prod` so Vercel builds; smoke hits `PRODUCTION_URL` `/api/health`. A failed smoke promotes the previous production deployment. Vercel Git auto-deploy is off (`vercel.json`).

## Tests

Vitest uses `DATABASE_URL_TEST`. Playwright uses `DATABASE_URL_E2E`. Both are dedicated Neon branches, and the Vitest suite wipes that database. Do not point either at production. Do not run two full suites at once.

## Check your work

Run `npm run typecheck` and the tests that cover the change. For a UI change, exercise the flow in the browser.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
