import { and, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";

import {
  addDays,
  calendarDateInTimeZone,
  daysBetween,
  formatCalendarDate,
  type CalendarDate,
} from "@/lib/calendar-date";
import type { OrbitDb } from "@/lib/db/client";
import { activity, monthly, space, spaceMember, task } from "@/lib/db/schema";

/** One line in a Morning brief list. `date` is YYYY-MM-DD. */
export interface MorningBriefItem {
  title: string;
  date: string;
}

export interface MorningBriefGroup {
  kind: "due" | "upcoming" | "completed";
  items: MorningBriefItem[];
}

export interface MorningBriefSpace {
  name: string;
  /** That Space's calendar today, YYYY-MM-DD. */
  today: string;
  groups: MorningBriefGroup[];
}

export interface MorningBrief {
  spaces: MorningBriefSpace[];
  overdue: { count: number; oldestDays: number } | null;
  /** True when any Due item falls on that Space's today. */
  dueToday: boolean;
}

interface MemberSpace {
  id: string;
  name: string;
  timezone: string;
  isPersonal: boolean;
  createdBy: string | null;
}

interface IncludedSpace {
  id: string;
  name: string;
  today: CalendarDate;
  todayIso: string;
  groups: MorningBriefGroup[];
}

/**
 * Local today, the Upcoming end (today plus 3 days), and the Completed
 * window (today-3 through today-1). Bounds are formatted YYYY-MM-DD so
 * they compare with stored due dates.
 */
function spaceWindow(now: Date, timezone: string) {
  const today = calendarDateInTimeZone(now, timezone);
  const todayIso = formatCalendarDate(today);
  return {
    today,
    todayIso,
    upcomingThrough: formatCalendarDate(addDays(today, 3)),
    completedFrom: formatCalendarDate(addDays(today, -3)),
    completedThrough: formatCalendarDate(addDays(today, -1)),
  };
}

/**
 * The Personal Space this person created. A membership in someone else's
 * Personal Space does not supply the send-day timezone.
 */
function personalMembership(
  memberships: MemberSpace[],
  userId: string,
): MemberSpace | undefined {
  return memberships.find(
    (membership) => membership.isPersonal && membership.createdBy === userId,
  );
}

function rowsBySpace<T extends { spaceId: string }>(rows: T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const list = grouped.get(row.spaceId);
    if (list) list.push(row);
    else grouped.set(row.spaceId, [row]);
  }
  return grouped;
}

function completionTitle(details: unknown): string | null {
  if (typeof details !== "object" || details === null || !("title" in details)) {
    return null;
  }
  const title = details.title;
  if (typeof title !== "string" || title.length === 0) return null;
  return title;
}

function byDateThenTitle(
  a: MorningBriefItem & { tie: string },
  b: MorningBriefItem & { tie: string },
): number {
  if (a.date < b.date) return -1;
  if (a.date > b.date) return 1;
  if (a.title < b.title) return -1;
  if (a.title > b.title) return 1;
  if (a.tie < b.tie) return -1;
  if (a.tie > b.tie) return 1;
  return 0;
}

function present(
  items: Array<MorningBriefItem & { tie: string }>,
): MorningBriefItem[] {
  return items
    .sort(byDateThenTitle)
    .map(({ title, date }) => ({ title, date }));
}

/**
 * Builds Due, Upcoming, and Completed for one person across every Space
 * they belong to. Returns null when there is nothing to report.
 *
 * Does not read the Morning brief switch and does not call requireMembership.
 * The hourly job decides who is opted in. Rows come only from Spaces where
 * this user is a Member.
 */
export async function buildMorningBrief(
  db: OrbitDb,
  userId: string,
  now: Date = new Date(),
): Promise<MorningBrief | null> {
  const memberships = await db
    .select({
      id: space.id,
      name: space.name,
      timezone: space.timezone,
      isPersonal: space.isPersonal,
      createdBy: space.createdBy,
    })
    .from(space)
    .innerJoin(spaceMember, eq(spaceMember.spaceId, space.id))
    .where(eq(spaceMember.userId, userId));

  if (memberships.length === 0) return null;

  const spaceIds = memberships.map((membership) => membership.id);
  // Previous 3 local days fit inside six UTC days of `now` for every offset.
  // The Space timezone decides which of these rows are actually in the window.
  const completedSince = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);

  const [openTasks, openMonthlies, completions] = await Promise.all([
    db
      .select({
        id: task.id,
        spaceId: task.spaceId,
        title: task.title,
        date: task.dueOn,
      })
      .from(task)
      .where(
        and(
          inArray(task.spaceId, spaceIds),
          isNull(task.completedAt),
          isNotNull(task.dueOn),
        ),
      ),
    db
      .select({
        id: monthly.id,
        spaceId: monthly.spaceId,
        title: monthly.title,
        date: monthly.nextDueOn,
      })
      .from(monthly)
      .where(inArray(monthly.spaceId, spaceIds)),
    db
      .select({
        id: activity.id,
        spaceId: activity.spaceId,
        details: activity.details,
        createdAt: activity.createdAt,
      })
      .from(activity)
      .where(
        and(
          inArray(activity.spaceId, spaceIds),
          eq(activity.action, "completed"),
          inArray(activity.entityType, ["task", "monthly"]),
          isNull(activity.undoneAt),
          gte(activity.createdAt, completedSince),
          lte(activity.createdAt, now),
        ),
      ),
  ]);

  const tasksBySpace = rowsBySpace(openTasks);
  const monthliesBySpace = rowsBySpace(openMonthlies);
  const completionsBySpace = rowsBySpace(completions);
  const included: IncludedSpace[] = [];

  for (const membership of memberships) {
    const window = spaceWindow(now, membership.timezone);
    const dated: Array<MorningBriefItem & { tie: string }> = [];
    for (const row of tasksBySpace.get(membership.id) ?? []) {
      if (!row.date) continue;
      dated.push({ title: row.title, date: row.date, tie: row.id });
    }
    for (const row of monthliesBySpace.get(membership.id) ?? []) {
      if (!row.date) continue;
      dated.push({ title: row.title, date: row.date, tie: row.id });
    }

    const due = present(dated.filter((item) => item.date <= window.todayIso));
    const upcoming = present(
      dated.filter(
        (item) =>
          item.date > window.todayIso && item.date <= window.upcomingThrough,
      ),
    );

    const completed: Array<MorningBriefItem & { tie: string }> = [];
    for (const row of completionsBySpace.get(membership.id) ?? []) {
      const title = completionTitle(row.details);
      if (!title) continue;
      const date = formatCalendarDate(
        calendarDateInTimeZone(row.createdAt, membership.timezone),
      );
      if (date < window.completedFrom || date > window.completedThrough) {
        continue;
      }
      completed.push({ title, date, tie: row.id });
    }

    const groups: MorningBriefGroup[] = [];
    if (due.length > 0) groups.push({ kind: "due", items: due });
    if (upcoming.length > 0) groups.push({ kind: "upcoming", items: upcoming });
    if (completed.length > 0) {
      groups.push({ kind: "completed", items: present(completed) });
    }
    if (groups.length === 0) continue;

    included.push({
      id: membership.id,
      name: membership.name,
      today: window.today,
      todayIso: window.todayIso,
      groups,
    });
  }

  if (included.length === 0) return null;

  const personal = personalMembership(memberships, userId);

  included.sort((left, right) => {
    if (personal && left.id === personal.id) return -1;
    if (personal && right.id === personal.id) return 1;
    if (left.name < right.name) return -1;
    if (left.name > right.name) return 1;
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });

  let overdueCount = 0;
  let oldestDays = 0;
  let dueToday = false;
  for (const current of included) {
    const due = current.groups.find((group) => group.kind === "due");
    if (!due) continue;
    for (const item of due.items) {
      if (item.date === current.todayIso) {
        dueToday = true;
        continue;
      }
      if (item.date > current.todayIso) continue;
      overdueCount += 1;
      const [year, month, day] = item.date.split("-").map(Number);
      const age = daysBetween({ year, month, day }, current.today);
      if (age > oldestDays) oldestDays = age;
    }
  }

  return {
    spaces: included.map(({ name, todayIso, groups }) => ({
      name,
      today: todayIso,
      groups,
    })),
    overdue: overdueCount === 0 ? null : { count: overdueCount, oldestDays },
    dueToday,
  };
}
