"use client";

import { useState } from "react";

import { TaskRow } from "./TaskRow";

interface CompletedTask {
  id: string;
  title: string;
  dueOn: string | null;
  assigneeId: string | null;
}

interface CompletedTasksSectionProps {
  spaceId: string;
  sectionId: string;
  /** Space-local today; forwarded so TaskRow's prop contract stays uniform. */
  todayIso: string;
  tasks: CompletedTask[];
  canMutate: boolean;
}

/**
 * The Daily view's completed list with its show/hide control. The rows ship
 * with the page's initial response, so visibility is pure client state -
 * toggling never revisits the server.
 */
export function CompletedTasksSection({
  spaceId,
  sectionId,
  todayIso,
  tasks,
  canMutate,
}: CompletedTasksSectionProps) {
  const [showSection, setShowSection] = useState(false);

  return (
    <div className="mt-3">
      <button
        type="button"
        aria-expanded={showSection}
        onClick={() => setShowSection((visible) => !visible)}
        className="font-sans text-[0.85rem] font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
      >
        {showSection ? "Hide completed" : `Show completed (${tasks.length})`}
      </button>
      {showSection ? (
        <div className="mt-2 overflow-hidden rounded border border-line bg-[color-mix(in_srgb,var(--panel)_70%,transparent)]">
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              spaceId={spaceId}
              sectionId={sectionId}
              taskId={task.id}
              title={task.title}
              dueOn={task.dueOn}
              todayIso={todayIso}
              assigneeId={task.assigneeId}
              completed={true}
              canMutate={canMutate}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
