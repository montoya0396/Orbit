/**
 * Overdue / Today for Upcoming and Monthlies. Visual treatment lives on
 * data-urgency in globals.css; this module only classifies the due day.
 */

export type DueUrgency = "overdue" | "today";

/** Compare a YYYY-MM-DD due date to Space-local today. */
export function dueUrgency(
  dateIso: string,
  todayIso: string,
): DueUrgency | null {
  if (dateIso < todayIso) return "overdue";
  if (dateIso === todayIso) return "today";
  return null;
}
