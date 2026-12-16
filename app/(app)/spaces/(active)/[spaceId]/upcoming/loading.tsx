/**
 * Streaming shell for the Upcoming view. Mirrors the page anatomy - panel
 * header, day-group labels, and timeline rows with the narrow date column -
 * so switching to Upcoming paints this instantly while the real groups
 * resolve.
 *
 * Purely presentational: no data access. The pulse is disabled globally for
 * reduced-motion users.
 */

/** Varied day-group label widths so groups read as distinct buckets. */
const GROUP_LABEL_WIDTHS = ["w-16", "w-12", "w-28"] as const;

/** First two skeleton groups echo Overdue / Today heat; the rest stay muted. */
const SKELETON_URGENCY = ["overdue", "today", null] as const;

export default function UpcomingLoading() {
  return (
    <div role="status">
      <span className="sr-only">Loading…</span>
      <div aria-hidden className="animate-pulse">
        <div className="overflow-hidden rounded border border-line bg-panel">
          <div className="px-4 pb-1.5 pt-3.5">
            <div className="h-2 w-20 rounded bg-line" />
          </div>
          <div className="border-t border-line">
            {GROUP_LABEL_WIDTHS.map((labelWidth, groupIndex) => {
              const urgency = SKELETON_URGENCY[groupIndex] ?? null;
              return (
                <section key={labelWidth}>
                  <div
                    className={[
                      "px-4 py-2",
                      urgency
                        ? [
                            "urgency-group-label",
                            groupIndex > 0 ? "urgency-top-rule" : "",
                          ].join(" ")
                        : groupIndex > 0
                          ? "mt-1 border-t border-line"
                          : "",
                    ].join(" ")}
                    data-urgency={urgency ?? undefined}
                  >
                    <div
                      className={[
                        "h-2 rounded",
                        labelWidth,
                        urgency ? "bg-current/40" : "bg-line",
                      ].join(" ")}
                    />
                  </div>
                  {[0, 1].map((rowIndex) => (
                    <div
                      key={`${labelWidth}-${rowIndex}`}
                      className={[
                        "flex items-start gap-3 border-t border-line px-4 py-3 first:border-t-0",
                        urgency ? "urgency-row" : "",
                      ].join(" ")}
                      data-urgency={urgency ?? undefined}
                    >
                      <div
                        className={[
                          "urgency-date ml-auto h-2.5 w-10 shrink-0 rounded",
                          urgency ? "bg-current/45" : "bg-line",
                        ].join(" ")}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="h-3.5 w-[52%] rounded bg-line" />
                        <div className="mt-1 h-2 w-24 rounded bg-line" />
                      </div>
                    </div>
                  ))}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
