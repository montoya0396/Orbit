import { Suspense } from "react";

import {
  dueUrgency,
  type DueUrgency,
} from "@/components/spaces/due-urgency";
import {
  UpcomingRow,
  type UpcomingSourceSection,
} from "@/components/spaces/UpcomingRow";
import {
  calendarDateInTimeZone,
  daysBetween,
  formatCalendarDate,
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
 * Upcoming timeline: Monthlies by next due plus dated, open Tasks across
 * all Sections of the Active Space. Days are resolved in the Space timezone.
 * There is no compose because Upcoming is not a Section. Day groups stay
 * here; each row is a client component so Done and Jump do not pull edit,
 * delete, move, or History onto this view.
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
        canMutate={viewer.can.mutateContent}
      />
    </Suspense>
  );
}

interface UpcomingEntry {
  key: string;
  entityId: string;
  kind: "task" | "monthly";
  title: string;
  /** Due calendar day, YYYY-MM-DD in the Space timezone. */
  date: string;
  /** Section list fields the row uses to choose its Jump target. */
  section: UpcomingSourceSection;
  assigneeName: string | null;
}

interface DayGroup {
  label: string;
  entries: UpcomingEntry[];
  urgency: DueUrgency | null;
}

interface UpcomingGroupsProps {
  spaceId: string;
  timezone: string;
  sections: (typeof section.$inferSelect)[];
  members: SpaceMemberPreview[];
  canMutate: boolean;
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
  canMutate,
}: UpcomingGroupsProps) {
  const timeline = await fetchUpcomingTimeline(getDb(), spaceId);
  const today = calendarDateInTimeZone(new Date(), timezone);
  const todayIso = formatCalendarDate(today);

  // Section fields and Assignees come from layout data in memory - no JOIN in the UNION.
  const entries: UpcomingEntry[] = timeline.map((row) => {
    const source = sections.find((item) => item.id === row.sectionId);
    return {
      key: `${row.kind}-${row.id}`,
      entityId: row.id,
      kind: row.kind,
      title: row.title,
      date: row.date,
      section: {
        id: row.sectionId,
        name: source?.name ?? null,
        kind: source?.kind ?? null,
        isSystem: source?.isSystem ?? false,
      },
      assigneeName: assigneeLabel(row.assigneeId, members),
    };
  });

  const overdue = entries.filter(
    (entry) => dueUrgency(entry.date, todayIso) === "overdue",
  );
  const dueToday = entries.filter(
    (entry) => dueUrgency(entry.date, todayIso) === "today",
  );

  const futureByDate = new Map<string, UpcomingEntry[]>();
  for (const entry of entries) {
    if (dueUrgency(entry.date, todayIso) !== null) continue;
    const bucket = futureByDate.get(entry.date) ?? [];
    bucket.push(entry);
    futureByDate.set(entry.date, bucket);
  }

  const groups: DayGroup[] = [
    ...(overdue.length > 0
      ? [{ label: "Overdue", entries: overdue, urgency: "overdue" as const }]
      : []),
    ...(dueToday.length > 0
      ? [{ label: "Today", entries: dueToday, urgency: "today" as const }]
      : []),
    ...[...futureByDate.entries()].map(([date, groupEntries]) => ({
      label: futureLabel(date, today),
      entries: groupEntries,
      urgency: null,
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
                group.urgency
                  ? [
                      "urgency-group-label",
                      index > 0 ? "urgency-top-rule" : "",
                    ].join(" ")
                  : ["text-muted", index > 0 ? "mt-1 border-t border-line" : ""].join(
                      " ",
                    ),
              ].join(" ")}
              data-urgency={group.urgency ?? undefined}
            >
              {group.label}
            </div>
            {group.entries.map((entry) => (
              <UpcomingRow
                key={entry.key}
                spaceId={spaceId}
                entityId={entry.entityId}
                kind={entry.kind}
                date={entry.date}
                title={entry.title}
                section={entry.section}
                assigneeName={entry.assigneeName}
                urgency={group.urgency}
                canMutate={canMutate}
              />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
