"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";

import { deleteTask, updateTask } from "@/lib/actions/tasks/tasks";
import { toggleComplete } from "@/lib/actions/toggle-complete/toggle-complete";
import { formatShortCalendarDate } from "@/lib/calendar-date";
import { MAX_TITLE_LENGTH } from "@/lib/content-limits";
import { assigneeLabel } from "@/lib/spaces/assignee-label";

import { EntityHistoryDialog } from "./ActivityList";
import { useActiveSpace } from "./ActiveSpaceProvider";
import { AssigneeName } from "./AssigneeName";
import { AssigneePicker } from "./AssigneePicker";
import { Button } from "./Button";
import { ConfirmDialog } from "./ConfirmDialog";
import { DatePicker } from "./DatePicker";
import { dueUrgency } from "./due-urgency";
import { MoveTaskDialog, moveDestinations } from "./MoveTaskDialog";
import { RowMenu, type RowMenuItem } from "./RowMenu";
import { useUndoToast } from "./UndoToast";

interface TaskRowProps {
  spaceId: string;
  taskId: string;
  /** The Section this Task is listed in; Move excludes it. */
  sectionId: string;
  title: string;
  dueOn: string | null;
  /** Space-local today, YYYY-MM-DD; drives Overdue / Today heat. */
  todayIso: string;
  assigneeId: string | null;
  completed: boolean;
  canMutate: boolean;
}

/**
 * One checklist row; the checkbox toggles completion in place. The row owns
 * its completed state: it flips instantly on click and reconciles against
 * the action's returned entity, so settling never waits for a re-render.
 * Completing raises the undo toast; reopening does not. Editors open Edit /
 * Move / History / Delete from the overflow menu. Read-only
 * Members get History only. History loads in its own dialog and does not use
 * this row's save transition. Edit is a form under the still-visible item;
 * Escape cancels. Move opens a Section picker (hidden when no other Section
 * accepts Tasks). Delete uses a one-step confirm; layout revalidation removes
 * the row after Move or Delete.
 */
export function TaskRow({
  spaceId,
  taskId,
  sectionId,
  title,
  dueOn,
  todayIso,
  assigneeId,
  completed,
  canMutate,
}: TaskRowProps) {
  const titleId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const { members, sections } = useActiveSpace();
  const { showUndoToast } = useUndoToast();
  const canMove = moveDestinations(sections, sectionId).length > 0;
  const [pending, startTransition] = useTransition();
  const [saveFailed, setSaveFailed] = useState(false);
  const [shownCompleted, setShownCompleted] = useState(completed);
  const [prevCompleted, setPrevCompleted] = useState(completed);
  const [isEditing, setIsEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [viewingHistory, setViewingHistory] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const [draftDueOn, setDraftDueOn] = useState(dueOn ?? "");
  const [draftAssigneeId, setDraftAssigneeId] = useState<string | null>(
    assigneeId,
  );
  const [editError, setEditError] = useState<string | null>(null);
  const displayAssignee = assigneeLabel(assigneeId, members);

  // Server refresh (undo, revalidation) changes completed. Adopt it during
  // render so an optimistic checkbox is not wiped until the prop moves.
  if (completed !== prevCompleted) {
    setPrevCompleted(completed);
    setShownCompleted(completed);
  }

  useEffect(() => {
    if (isEditing) titleRef.current?.focus();
  }, [isEditing]);

  function toggle() {
    if (pending) return;
    const completing = !shownCompleted;
    setSaveFailed(false);
    setShownCompleted(completing);
    startTransition(async () => {
      const result = await toggleComplete({
        spaceId,
        entity: "task",
        entityId: taskId,
      });
      if (result.ok) {
        if (result.data.entity === "task") {
          const completedNow = result.data.task.completedAt !== null;
          setShownCompleted(completedNow);
          if (completing && completedNow) {
            showUndoToast({ kind: "task", taskId, title });
          }
        }
      } else {
        setShownCompleted(!completing);
        setSaveFailed(true);
      }
    });
  }

  function startEdit() {
    setDraftTitle(title);
    setDraftDueOn(dueOn ?? "");
    setDraftAssigneeId(assigneeId);
    setEditError(null);
    setSaveFailed(false);
    setIsEditing(true);
  }

  function cancelEdit() {
    setIsEditing(false);
    setEditError(null);
  }

  function save() {
    if (pending) return;
    const trimmedTitle = draftTitle.trim();
    if (!trimmedTitle) {
      setEditError("Task title cannot be empty");
      return;
    }

    setEditError(null);
    startTransition(async () => {
      const result = await updateTask({
        spaceId,
        taskId,
        title: trimmedTitle,
        dueOn: draftDueOn === "" ? null : draftDueOn,
        ...(draftAssigneeId !== assigneeId
          ? { assigneeId: draftAssigneeId }
          : {}),
      });
      if (result.ok) {
        setIsEditing(false);
      } else {
        setEditError(result.error.message);
      }
    });
  }

  const historyItem: RowMenuItem = {
    label: "History",
    onSelect: () => setViewingHistory(true),
  };
  const menuItems: RowMenuItem[] = canMutate
    ? [
        { label: "Edit", onSelect: startEdit },
        ...(canMove
          ? [{ label: "Move", onSelect: () => setMoving(true) }]
          : []),
        historyItem,
        {
          label: "Delete",
          tone: "danger",
          onSelect: () => setConfirmingDelete(true),
        },
      ]
    : [historyItem];

  // Open Tasks only: completed rows stay quiet even when the due day is past.
  const urgency =
    !shownCompleted && dueOn ? dueUrgency(dueOn, todayIso) : null;

  return (
    <div
      className={[
        "border-b border-line px-4 py-3 last:border-b-0",
        pending && !isEditing ? "opacity-60" : "",
        shownCompleted ? "text-muted" : "",
        isEditing
          ? "bg-[color-mix(in_srgb,var(--bg)_35%,var(--panel))]"
          : urgency
            ? "urgency-row"
            : "",
      ].join(" ")}
      data-urgency={!isEditing ? (urgency ?? undefined) : undefined}
    >
      <div className="flex items-center gap-3">
        {canMutate ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={shownCompleted}
            aria-label={shownCompleted ? `Reopen ${title}` : `Complete ${title}`}
            disabled={pending}
            onClick={toggle}
            className={[
              "grid size-5 shrink-0 place-items-center rounded border font-sans text-[0.7rem] font-bold",
              shownCompleted
                ? "border-accent bg-accent text-white"
                : "border-line bg-panel hover:border-muted",
            ].join(" ")}
          >
            {shownCompleted ? "✓" : ""}
          </button>
        ) : (
          <span
            aria-hidden
            className={[
              "size-5 shrink-0 rounded border",
              shownCompleted ? "border-accent bg-accent" : "border-line",
            ].join(" ")}
          />
        )}
        <span
          className={[
            "min-w-0 flex-1 truncate text-[0.95rem]",
            shownCompleted ? "line-through" : "font-medium text-ink",
          ].join(" ")}
        >
          {title}
        </span>
        {displayAssignee ? <AssigneeName name={displayAssignee} /> : null}
        {dueOn ? (
          <span
            className={[
              "font-mono text-[0.72rem] uppercase tracking-[0.05em]",
              urgency ? "urgency-date" : "text-muted",
            ].join(" ")}
          >
            {formatShortCalendarDate(dueOn)}
          </span>
        ) : null}
        <RowMenu
          label={`Actions for ${title}`}
          items={isEditing ? [historyItem] : menuItems}
        />
      </div>
      {isEditing && canMutate ? (
        <form
          aria-label={`Edit ${title}`}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !pending) {
              event.preventDefault();
              cancelEdit();
            }
          }}
          className="mb-[0.15rem] ml-8 mt-[0.65rem] border border-line border-l-2 border-l-accent bg-bg px-[0.85rem] py-3 max-sm:ml-2"
        >
          <p className="mb-[0.55rem] font-mono text-[0.58rem] uppercase tracking-[0.08em] text-muted">
            Edit Task
          </p>
          <input
            ref={titleRef}
            id={titleId}
            type="text"
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
            aria-label="Task title"
            maxLength={MAX_TITLE_LENGTH}
            disabled={pending}
            className="mb-[0.45rem] w-full rounded border border-line bg-panel px-[0.7rem] py-2 text-[0.92rem] font-medium outline-none focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
          />
          <DatePicker
            label="Due date (optional)"
            value={draftDueOn}
            onChange={setDraftDueOn}
            disabled={pending}
            className="mb-[0.45rem]"
          />
          <div className="mb-[0.45rem]">
            <AssigneePicker
              value={draftAssigneeId}
              onChange={setDraftAssigneeId}
              disabled={pending}
            />
          </div>
          <div className="flex flex-wrap items-center gap-[0.4rem]">
            <Button
              type="submit"
              pending={pending}
              pendingLabel="Saving…"
              className="rounded bg-ink px-[0.75rem] py-[0.32rem] text-[0.76rem] font-semibold text-white hover:bg-[#3a3631] disabled:opacity-50"
            >
              Save
            </Button>
            <button
              type="button"
              onClick={cancelEdit}
              disabled={pending}
              className="rounded bg-transparent px-[0.45rem] py-[0.32rem] font-sans text-[0.76rem] font-semibold text-muted hover:text-ink disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
          {editError ? (
            <p role="alert" className="mt-[0.45rem] text-[0.8rem] font-medium text-accent">
              {editError}
            </p>
          ) : null}
        </form>
      ) : null}
      {saveFailed ? (
        <p role="alert" className="mt-1 pl-8 text-[0.75rem] font-medium text-accent">
          Could not save that change. Try again.
        </p>
      ) : null}
      {moving ? (
        <MoveTaskDialog
          spaceId={spaceId}
          taskId={taskId}
          sectionId={sectionId}
          onClose={() => setMoving(false)}
        />
      ) : null}
      {viewingHistory ? (
        <EntityHistoryDialog
          spaceId={spaceId}
          entityType="task"
          entityId={taskId}
          onClose={() => setViewingHistory(false)}
        />
      ) : null}
      {confirmingDelete ? (
        <ConfirmDialog
          title="Delete Task"
          description={
            <>
              Delete {title}? This cannot be undone.
            </>
          }
          onConfirm={() => deleteTask({ spaceId, taskId })}
          onConfirmed={() => {}}
          onClose={() => setConfirmingDelete(false)}
        />
      ) : null}
    </div>
  );
}
