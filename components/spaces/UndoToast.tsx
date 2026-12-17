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
  type CSSProperties,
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
 * Top-center ledger strip (prototype 1) with prototype 4's accent drain bar.
 * Centered in the Active Space column so the sidebar does not pull it off.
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
  const drainMs = refusal ? REFUSAL_DISMISS_MS : UNDO_DISMISS_MS;

  useEffect(() => {
    if (toastId === null || pending) return;
    const id = toastId;
    const timer = window.setTimeout(() => onDismiss(id), drainMs);
    return () => window.clearTimeout(timer);
  }, [toastId, refusal, pending, drainMs, onDismiss]);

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
    <div className="pointer-events-none fixed inset-x-0 top-0 z-20 flex justify-center pt-4 lg:pl-(--sidebar-w)">
      <div className="w-full max-w-[26rem] px-4">
        <div
          ref={panelRef}
          role={toast.refusal ? "alert" : "status"}
          aria-live={toast.refusal ? "assertive" : "polite"}
          aria-atomic="true"
          className="pointer-events-auto relative overflow-hidden rounded border border-line bg-panel shadow-[0_10px_28px_rgba(28,25,23,0.1)]"
        >
          <div className="flex items-center gap-3 px-3.5 pb-3 pt-2.5">
            <div className="min-w-0 flex-1">
              {toast.refusal ? (
                <p className="text-[0.9rem] font-medium text-ink">
                  {toast.refusal}
                </p>
              ) : (
                <>
                  <p className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted">
                    Undo window
                  </p>
                  <p className="mt-0.5 truncate text-[0.95rem] font-semibold text-ink">
                    {request.title}
                  </p>
                  {request.kind === "monthly" ? (
                    <p className="mt-0.5 truncate text-[0.78rem] text-muted">
                      Undo restores {request.priorDueLabel}
                    </p>
                  ) : (
                    <p className="mt-0.5 truncate text-[0.78rem] text-muted">
                      Reopen from this window
                    </p>
                  )}
                  {toast.error ? (
                    <p className="mt-0.5 text-[0.8rem] font-medium text-accent">
                      {toast.error}
                    </p>
                  ) : null}
                </>
              )}
            </div>
            {toast.refusal ? null : (
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  pending={pending}
                  pendingLabel="Undoing…"
                  onClick={onUndo}
                  className="rounded bg-ink px-2.5 py-1.5 text-[0.78rem] font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Undo
                </Button>
                <button
                  type="button"
                  onClick={() => onDismiss(toast.id)}
                  disabled={pending}
                  className="rounded px-2 py-1.5 font-sans text-[0.78rem] font-semibold text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
          {!pending ? (
            <div
              key={`${toast.id}-${toast.refusal ? "refusal" : "offer"}`}
              aria-hidden
              className="undo-toast-drain absolute inset-x-0 bottom-0 h-[3px] bg-accent"
              style={
                { "--undo-toast-ms": `${drainMs}ms` } as CSSProperties
              }
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
