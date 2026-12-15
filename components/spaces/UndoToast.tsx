"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";

import { undoMonthlyCompletion } from "@/lib/actions/monthlies/monthlies";
import { reopenTask } from "@/lib/actions/tasks/tasks";

import { Button } from "./Button";

/** How long a successful complete's undo offer stays up. */
const UNDO_DISMISS_MS = 8_000;

/** How long the refused Monthly undo copy stays up before the toast clears. */
const REFUSAL_DISMISS_MS = 4_000;

const PERIOD_ALREADY_CHANGED = "That period already changed.";

/**
 * What Undo should restore. Display only: Monthly undo sends the activity id,
 * and Task undo sends the task id. spaceId comes from the provider.
 */
interface UndoToastRestored {
  /**
   * Called after Undo succeeds. Upcoming uses this to release a one-way Done
   * button when the row stays mounted (a Task's due date does not change).
   */
  onUndone?: () => void;
}

export type UndoToastRequest =
  | ({
      kind: "monthly";
      /** Activity row from the completion. Undo does not accept a due date. */
      activityId: string;
      title: string;
      /**
       * Short prior due text, for example "Sep 1". The toast renders it as
       * "Undo restores {priorDueLabel}".
       */
      priorDueLabel: string;
    } & UndoToastRestored)
  | ({
      kind: "task";
      taskId: string;
      title: string;
    } & UndoToastRestored);

interface UndoToastModel {
  id: number;
  request: UndoToastRequest;
  /** Set when Monthly undo is refused. Replaces the undo offer. */
  refusal: string | null;
  /** Recoverable failure. Undo stays available. */
  error: string | null;
}

interface UndoToastContextValue {
  showUndoToast: (request: UndoToastRequest) => void;
}

const UndoToastContext = createContext<UndoToastContextValue | null>(null);

/**
 * Space-scoped undo toast. One slot: a later complete replaces whatever is
 * showing, including another complete of the same Task or Monthly. Mount from
 * SpaceLayout, keyed by spaceId, so Upcoming / Daily / Monthlies keep it and
 * a Space switch drops it.
 */
export function UndoToastProvider({
  spaceId,
  children,
}: {
  spaceId: string;
  children: ReactNode;
}) {
  const [toast, setToast] = useState<UndoToastModel | null>(null);
  const [pendingId, setPendingId] = useState<number | null>(null);
  const idRef = useRef(0);
  const pendingIdRef = useRef<number | null>(null);
  const [, startTransition] = useTransition();

  const showUndoToast = useCallback((request: UndoToastRequest) => {
    idRef.current += 1;
    setToast({
      id: idRef.current,
      request,
      refusal: null,
      error: null,
    });
  }, []);

  const clearToast = useCallback((id: number) => {
    if (pendingIdRef.current === id) return;
    setToast((latest) => (latest?.id === id ? null : latest));
  }, []);

  function undo() {
    if (!toast || toast.refusal) return;
    if (pendingIdRef.current === toast.id) return;

    const snapshot = toast;
    pendingIdRef.current = snapshot.id;
    setPendingId(snapshot.id);

    startTransition(async () => {
      try {
        const result =
          snapshot.request.kind === "task"
            ? await reopenTask({
                spaceId,
                taskId: snapshot.request.taskId,
              })
            : await undoMonthlyCompletion({
                spaceId,
                activityId: snapshot.request.activityId,
              });

        if (result.ok) snapshot.request.onUndone?.();
        setToast((latest) => {
          if (!latest || latest.id !== snapshot.id) return latest;
          if (result.ok) return null;
          if (
            snapshot.request.kind === "monthly" &&
            result.error.code === "MONTHLY_UNDO_CONFLICT"
          ) {
            return {
              ...latest,
              refusal: PERIOD_ALREADY_CHANGED,
              error: null,
            };
          }
          return {
            ...latest,
            refusal: null,
            error: result.error.message,
          };
        });
      } finally {
        if (pendingIdRef.current === snapshot.id) {
          pendingIdRef.current = null;
        }
        setPendingId((active) => (active === snapshot.id ? null : active));
      }
    });
  }

  const api = useMemo(() => ({ showUndoToast }), [showUndoToast]);
  const pending = toast !== null && pendingId === toast.id;

  return (
    <UndoToastContext.Provider value={api}>
      {children}
      <UndoToastPanel
        toast={toast}
        pending={pending}
        onUndo={undo}
        onDismiss={clearToast}
      />
    </UndoToastContext.Provider>
  );
}

/**
 * Undo offer for the Active Space. Call after a Task or Monthly complete
 * succeeds. A later call replaces the current toast.
 */
export function useUndoToast(): {
  showUndoToast: (request: UndoToastRequest) => void;
} {
  const value = useContext(UndoToastContext);
  if (!value) {
    throw new Error("useUndoToast must be used within UndoToastProvider");
  }
  return value;
}

interface UndoToastPanelProps {
  toast: UndoToastModel | null;
  pending: boolean;
  onUndo: () => void;
  onDismiss: (id: number) => void;
}

/**
 * Viewport-fixed, aligned with the Active Space column: same max width as
 * SpaceLayout's main, and the same desktop sidebar offset as SpaceSidebarShell.
 * Rendered beside main so main's overflow-x clipping cannot hide it.
 */
function UndoToastPanel({
  toast,
  pending,
  onUndo,
  onDismiss,
}: UndoToastPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const toastId = toast?.id ?? null;
  const refusal = toast?.refusal ?? null;

  useEffect(() => {
    if (toastId === null || pending) return;
    const id = toastId;
    const delay = refusal ? REFUSAL_DISMISS_MS : UNDO_DISMISS_MS;
    const timer = window.setTimeout(() => onDismiss(id), delay);
    return () => window.clearTimeout(timer);
  }, [toastId, refusal, pending, onDismiss]);

  useEffect(() => {
    if (toastId === null) return;
    const id = toastId;

    function onPointerDown(event: PointerEvent) {
      if (event.button !== 0) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target)) return;
      // Dialogs and row menus sit above the toast; using them is not click-away.
      if (
        target instanceof Element &&
        target.closest("[role='dialog'], [role='menu']")
      ) {
        return;
      }
      onDismiss(id);
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[role='dialog'], [role='menu']")) return;
      onDismiss(id);
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [toastId, onDismiss]);

  if (!toast) return null;

  const request = toast.request;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center pb-4 lg:pl-(--sidebar-w)">
      <div className="w-full max-w-[720px] px-4 sm:px-6">
        <div
          ref={panelRef}
          role={toast.refusal ? "alert" : "status"}
          aria-live={toast.refusal ? "assertive" : "polite"}
          aria-atomic="true"
          className="pointer-events-auto flex items-center gap-3 rounded border border-line bg-panel px-3.5 py-2.5 shadow-[0_12px_32px_rgba(28,25,23,0.12)]"
        >
          <div className="min-w-0 flex-1">
            {toast.refusal ? (
              <p className="text-[0.9rem] font-medium text-ink">{toast.refusal}</p>
            ) : (
              <>
                <p className="truncate text-[0.95rem] font-medium text-ink">
                  {request.title}
                </p>
                {request.kind === "monthly" ? (
                  <p className="mt-0.5 truncate text-[0.8rem] text-muted">
                    Undo restores {request.priorDueLabel}
                  </p>
                ) : null}
                {toast.error ? (
                  <p className="mt-0.5 text-[0.8rem] font-medium text-accent">
                    {toast.error}
                  </p>
                ) : null}
              </>
            )}
          </div>
          {toast.refusal ? null : (
            <Button
              type="button"
              pending={pending}
              pendingLabel="Undoing…"
              onClick={onUndo}
              className="shrink-0 rounded bg-ink px-3 py-1.5 text-[0.8rem] font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Undo
            </Button>
          )}
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            disabled={pending}
            className="shrink-0 rounded px-2 py-1.5 text-[0.8rem] font-semibold text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}
