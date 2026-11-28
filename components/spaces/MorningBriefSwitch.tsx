"use client";

import { useState, useTransition, type FormEvent } from "react";

import { setMorningBriefSchedule } from "@/lib/actions/morning-brief";
import type { MorningBriefSchedule } from "@/lib/services/morning-brief-preference";
import { normalizeTimeZone } from "@/lib/timezone";

import { Dialog, DialogField } from "./Dialog";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function hourLabel(hour: number): string {
  const suffix = hour < 12 ? "AM" : "PM";
  const clock = hour % 12 === 0 ? 12 : hour % 12;
  return `${clock}:00 ${suffix}`;
}

function browserTimeZone(): string {
  return (
    normalizeTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ??
    "UTC"
  );
}

/**
 * One Morning brief switch for the signed-in person. Turning it on asks for
 * an hour. The browser timezone is saved with that hour and shown beside it.
 * Turning it off keeps the hour. Failure leaves the previous value.
 */
export function MorningBriefSwitch({
  schedule,
}: {
  schedule: MorningBriefSchedule;
}) {
  const [current, setCurrent] = useState(schedule);
  const [picking, setPicking] = useState(false);
  const [hour, setHour] = useState(schedule.hour ?? 7);
  const [zone, setZone] = useState(schedule.timeZone ?? "UTC");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function openPicker() {
    if (pending) return;
    setError(null);
    setHour(current.hour ?? 7);
    setZone(
      current.enabled && current.timeZone ? current.timeZone : browserTimeZone(),
    );
    setPicking(true);
  }

  function turnOff() {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await setMorningBriefSchedule({ enabled: false });
      if (result.ok) {
        setCurrent(result.data);
        return;
      }
      setError(result.error.message);
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const result = await setMorningBriefSchedule({
        enabled: true,
        hour,
        timeZone: zone,
      });
      if (result.ok) {
        setCurrent(result.data);
        setPicking(false);
        return;
      }
      setError(result.error.message);
    });
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        {current.enabled && current.hour !== null ? (
          <button
            type="button"
            onClick={openPicker}
            disabled={pending}
            className="inline-flex items-center rounded-md border border-line bg-panel px-[0.7rem] py-[0.42rem] text-[0.78rem] font-semibold text-ink transition-colors hover:border-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-60"
          >
            {hourLabel(current.hour)}
          </button>
        ) : null}
        <button
          type="button"
          role="switch"
          aria-checked={current.enabled}
          disabled={pending}
          onClick={current.enabled ? turnOff : openPicker}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-panel px-[0.7rem] py-[0.42rem] text-[0.78rem] font-semibold text-ink transition-colors hover:border-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-60"
        >
          Morning brief
          <span
            aria-hidden="true"
            className={[
              "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border px-0.5",
              current.enabled
                ? "justify-end border-accent bg-accent"
                : "justify-start border-muted bg-panel",
            ].join(" ")}
          >
            <span
              className={[
                "size-2.5 rounded-full",
                current.enabled ? "bg-panel" : "bg-ink",
              ].join(" ")}
            />
          </span>
        </button>
      </div>
      {current.enabled && current.timeZone ? (
        <p className="text-right text-[0.75rem] text-muted">{current.timeZone}</p>
      ) : null}
      {error && !picking ? (
        <p role="alert" className="max-w-48 text-right text-[0.8rem] text-muted">
          {error}
        </p>
      ) : null}
      {picking ? (
        <Dialog
          title="Morning brief"
          onClose={() => {
            if (!pending) setPicking(false);
          }}
          pending={pending}
          error={error}
          submitLabel={current.enabled ? "Save" : "Turn on"}
          pendingLabel="Saving…"
          onSubmit={save}
        >
          <DialogField label="Hour" htmlFor="morning-brief-hour">
            <select
              id="morning-brief-hour"
              value={hour}
              onChange={(event) => setHour(Number(event.target.value))}
              className="w-full rounded border border-line bg-panel px-3 py-2 text-[0.92rem] text-ink outline-none focus:border-accent"
            >
              {HOURS.map((value) => (
                <option key={value} value={value}>
                  {hourLabel(value)}
                </option>
              ))}
            </select>
          </DialogField>
          <p className="text-[0.85rem] text-muted">{zone}</p>
        </Dialog>
      ) : null}
    </div>
  );
}
