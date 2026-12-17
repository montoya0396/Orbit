"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import { toggleComplete } from "@/lib/actions/toggle-complete/toggle-complete";
import { formatShortCalendarDate } from "@/lib/calendar-date";
import type { SectionKind } from "@/lib/db/schema";
import { customSectionPath, spaceSectionPath } from "@/lib/spaces/paths";

import { AssigneeName } from "./AssigneeName";
import { type DueUrgency } from "./due-urgency";
import { useUndoToast } from "./UndoToast";

/** Section fields already loaded by getActiveSpace, used only for Jump. */
export interface UpcomingSourceSection {
  id: string;
  /** Null when this id is missing from the Section list. */
  name: string | null;
  kind: SectionKind | null;
  isSystem: boolean;
}

interface UpcomingRowProps {
  spaceId: string;
  entityId: string;
  kind: "task" | "monthly";
  /** Due calendar day the row is showing, YYYY-MM-DD. */
  date: string;
  title: string;
  section: UpcomingSourceSection;
  assigneeName: string | null;
  /** Overdue / Today heat rail; null for future day groups. */
  urgency: DueUrgency | null;
  canMutate: boolean;
}

/**
 * Kind-line target. A Monthly always opens Monthlies. A Task opens Daily
 * when its Section is the system Daily Section, Monthlies when that is the
 * system Monthlies Section, and otherwise the custom Section for section.id.
 */
function upcomingJumpPath(
  spaceId: string,
  kind: "task" | "monthly",
  section: UpcomingSourceSection,
): string {
  if (
    kind === "monthly" ||
    (section.isSystem && section.kind === "monthlies")
  ) {
    return spaceSectionPath(spaceId, "monthlies");
  }
  if (section.isSystem && section.kind === "daily") {
    return spaceSectionPath(spaceId, "daily");
  }
  return customSectionPath(spaceId, section.id);
}

/** "Monthly", or "Task · {section name}" when the Section list has a name. */
function upcomingKindLine(
  kind: "task" | "monthly",
  section: UpcomingSourceSection,
): string {
  if (kind === "monthly") return "Monthly";
  if (section.name) return `Task · ${section.name}`;
  return "Task";
}

/**
 * One Upcoming row: short date, title, kind-line Jump, and Assignee when
 * set. Editors and Owners get one-way Done. Read-only Members get the same
 * row and Jump link with no Done control. There is no edit, delete, move,
 * or History on this view.
 *
 * Done writes immediately. A Task leaves Upcoming after revalidation; a
 * Monthly stays, and the server moves it into the day group for its new
 * due date. After a successful Done the button stays acknowledged so a
 * second click cannot reopen the Task or advance the Monthly again. Undo
 * releases that lock. A date change from revalidation does too, so a Monthly
 * that moved groups can be completed again. A failed Done releases the
 * button and does not raise the undo toast.
 */
export function UpcomingRow({
  spaceId,
  entityId,
  kind,
  date,
  title,
  section,
  assigneeName,
  urgency,
  canMutate,
}: UpcomingRowProps) {
  const { showUndoToast } = useUndoToast();
  const [pending, startTransition] = useTransition();
  const [saveFailed, setSaveFailed] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [seenDate, setSeenDate] = useState(date);
  // Blocks a second click before `acknowledged` paints. Touched only from
  // the handler, never during render.
  const inFlight = useRef(false);

  // Same instance can stay mounted when a Monthly remains in Overdue, or
  // when undo restores a due date. Follow the server date here so the
  // Done lock does not outlive that refresh.
  if (date !== seenDate) {
    setSeenDate(date);
    setAcknowledged(false);
  }

  function complete() {
    if (!canMutate || inFlight.current || acknowledged) return;
    inFlight.current = true;
    setSaveFailed(false);
    setAcknowledged(true);
    const priorDueLabel = formatShortCalendarDate(date);

    startTransition(async () => {
      let hold = false;
      try {
        const result = await toggleComplete({
          spaceId,
          entity: kind,
          entityId,
        });
        if (!result.ok) {
          setSaveFailed(true);
          return;
        }
        if (kind === "task" && result.data.entity === "task") {
          showUndoToast({
            kind: "task",
            taskId: entityId,
            title,
            onUndone: () => setAcknowledged(false),
          });
          hold = true;
          return;
        }
        if (kind === "monthly" && result.data.entity === "monthly") {
          showUndoToast({
            kind: "monthly",
            activityId: result.data.activityId,
            title,
            priorDueLabel,
            onUndone: () => setAcknowledged(false),
          });
          hold = true;
          return;
        }
        setSaveFailed(true);
      } finally {
        inFlight.current = false;
        if (!hold) setAcknowledged(false);
      }
    });
  }

  const kindLine = upcomingKindLine(kind, section);
  const href = upcomingJumpPath(spaceId, kind, section);

  return (
    <div
      className={[
        "flex items-start gap-3 border-t border-line px-4 py-3 first:border-t-0",
        urgency ? "urgency-row" : "",
        pending ? "opacity-60" : "",
      ].join(" ")}
      data-urgency={urgency ?? undefined}
    >
      <span
        className={[
          "w-16 shrink-0 pt-0.5 text-right font-mono text-[0.72rem] uppercase tracking-wider",
          urgency ? "urgency-date" : "text-muted",
        ].join(" ")}
      >
        {formatShortCalendarDate(date)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[0.95rem] font-medium text-ink">
              {title}
            </div>
            <div className="mt-0.5 flex min-w-0 items-baseline gap-1.5">
              <Link
                href={href}
                className="min-w-0 truncate font-mono text-[0.68rem] uppercase tracking-wider text-muted no-underline underline-offset-2 hover:text-ink hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {kindLine}
              </Link>
              {assigneeName ? (
                <>
                  <span aria-hidden className="font-mono text-[0.75rem] text-muted">
                    ·
                  </span>
                  <AssigneeName name={assigneeName} className="text-[0.75rem]" />
                </>
              ) : null}
            </div>
          </div>
          {canMutate ? (
            <button
              type="button"
              aria-label={
                kind === "monthly"
                  ? `Mark ${title} done for this period`
                  : `Mark ${title} done`
              }
              aria-busy={pending || undefined}
              disabled={acknowledged || pending}
              onClick={complete}
              className={[
                "inline-flex shrink-0 items-center whitespace-nowrap rounded border px-2 py-0.5 font-sans text-[0.72rem] font-semibold leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                acknowledged
                  ? "border-teal bg-teal text-white"
                  : "border-line bg-panel hover:border-muted",
              ].join(" ")}
            >
              {acknowledged ? "✓ Done" : "Done"}
            </button>
          ) : null}
        </div>
        {saveFailed ? (
          <p role="alert" className="mt-1 text-[0.75rem] font-medium text-accent">
            Could not save that change. Try again.
          </p>
        ) : null}
      </div>
    </div>
  );
}
