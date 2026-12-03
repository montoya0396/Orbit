import { Suspense } from "react";

import {
  calendarDateInTimeZone,
  daysBetween,
  formatCalendarDate,
  formatShortCalendarDate,
} from "@/lib/calendar-date";
import { getDb } from "@/lib/db/client";
import type { section } from "@/lib/db/schema";
import {
  getActiveSpace,
  type SpaceMemberPreview,
} from "@/lib/spaces/active-space";
import { assigneeLabel } from "@/lib/spaces/assignee-label";
import { resolveSpaceContext } from "@/lib/spaces/params";
import { fetchUpcomingTimeline } from "@/lib/spaces/queries/fetch-upcoming-timeline";

import UpcomingLoading from "./loading";

interface UpcomingPageProps {
  params: Promise<{ spaceId: string }>;
}

/**
 * The read-only Upcoming timeline: Monthlies by next due plus dated, open
 * Tasks across all Sections of the Active Space. Days are resolved in the
 * Space timezone; there is no compose because Upcoming is not a Section.
 *
 * The whole panel streams in behind Suspense; the route's loading.tsx does
 * double duty as the fallback so there is one skeleton per route.
 */
export default async function UpcomingPage({ params }: UpcomingPageProps) {
  const spaceId = await resolveSpaceContext(params);
  const { viewer, sections, members } = await getActiveSpace(spaceId);

  return (
    <Suspense fallback={<UpcomingLoading />}>
      <UpcomingGroups
        spaceId={spaceId}
        timezone={viewer.space.timezone}
        sections={sections}
        members={members}
      />
    </Suspense>
  );
}

interface UpcomingEntry {
  key: string;
  title: string;
  /** Due calendar day, YYYY-MM-DD in the Space timezone. */
  date: string;
  kindLabel: "Monthly" | "Task";
  sectionName: string | null;
  assigneeName: string | null;
}

interface DayGroup {
  label: string;
  entries: UpcomingEntry[];
  urgent: boolean;
}

interface UpcomingGroupsProps {
  spaceId: string;
  timezone: string;
  sections: (typeof section.$inferSelect)[];
  members: SpaceMemberPreview[];
}

/** "In 4 days · Fri Aug 1" for future days, computed against Space today. */
function futureLabel(
  date: string,
  today: { year: number; month: number; day: number },
): string {
  const [year, month, day] = date.split("-").map(Number);
  const days = daysBetween(today, { year, month, day });
  const weekday = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));

  return days === 1 ? `Tomorrow · ${weekday}` : `In ${days} days · ${weekday}`;
}

/**
 * The streamed content: Monthlies by next due plus dated, open Tasks across
 * all Sections of the Active Space, grouped into days.
 */
async function UpcomingGroups({
  spaceId,
  timezone,
  sections,
  members,
}: UpcomingGroupsProps) {
  const timeline = await fetchUpcomingTimeline(getDb(), spaceId);
  const sectionNames = new Map(sections.map((s) => [s.id, s.name]));
  const today = calendarDateInTimeZone(new Date(), timezone);
  const todayIso = formatCalendarDate(today);

  // Section names and Assignees come from layout data in memory - no JOIN in the UNION.
  const entries: UpcomingEntry[] = timeline.map((row) => ({
    key: `${row.kind}-${row.id}`,
    title: row.title,
    date: row.date,
    kindLabel: row.kind === "monthly" ? ("Monthly" as const) : ("Task" as const),
    sectionName:
      row.kind === "task" ? (sectionNames.get(row.sectionId) ?? null) : null,
    assigneeName: assigneeLabel(row.assigneeId, members),
  }));

  const overdue = entries.filter((entry) => entry.date < todayIso);
  const dueToday = entries.filter((entry) => entry.date === todayIso);

  const futureByDate = new Map<string, UpcomingEntry[]>();
  for (const entry of entries) {
    if (entry.date <= todayIso) continue;
    const bucket = futureByDate.get(entry.date) ?? [];
    bucket.push(entry);
    futureByDate.set(entry.date, bucket);
  }

  const groups: DayGroup[] = [
    ...(overdue.length > 0
      ? [{ label: "Overdue", entries: overdue, urgent: true }]
      : []),
    ...(dueToday.length > 0
      ? [{ label: "Today", entries: dueToday, urgent: true }]
      : []),
    ...[...futureByDate.entries()].map(([date, groupEntries]) => ({
      label: futureLabel(date, today),
      entries: groupEntries,
      urgent: false,
    })),
  ];

  if (groups.length === 0) {
    return (
      <div className="overflow-hidden rounded border border-line bg-panel">
        <div className="px-4 pb-1.5 pt-3.5 font-mono text-[0.68rem] uppercase tracking-[0.06em] text-muted">
          Upcoming
        </div>
        <div className="border-t border-line px-4 py-10 text-center text-[0.9rem] text-muted">
          Nothing scheduled yet.
        </div>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded border border-line bg-panel">
      <div className="px-4 pb-1.5 pt-3.5 font-mono text-[0.68rem] uppercase tracking-[0.06em] text-muted">
        Upcoming
      </div>
      <div className="border-t border-line">
        {groups.map((group, index) => (
          <section key={group.label}>
            <div
              className={[
                "px-4 py-2 font-mono text-[0.68rem] uppercase tracking-[0.06em]",
                index > 0 ? "mt-1 border-t border-line" : "",
                group.urgent ? "font-semibold text-accent" : "text-muted",
              ].join(" ")}
            >
              {group.label}
            </div>
            {group.entries.map((entry) => (
              <div
                key={entry.key}
                className="flex items-start gap-3 border-t border-line px-4 py-3 first:border-t-0"
              >
                <span
                  className={[
                    "w-16 shrink-0 pt-0.5 text-right font-mono text-[0.72rem] uppercase tracking-wider",
                    group.urgent ? "text-accent" : "text-muted",
                  ].join(" ")}
                >
                  {formatShortCalendarDate(entry.date)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[0.95rem] font-medium text-ink">
                    {entry.title}
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate font-mono text-[0.68rem] uppercase tracking-wider text-muted">
                      {[entry.kindLabel, entry.sectionName]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    {entry.assigneeName ? (
                      <span className="min-w-0 truncate text-[0.75rem] text-muted">
                        <span aria-hidden className="mr-1.5">
                          ·
                        </span>
                        {entry.assigneeName}
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
