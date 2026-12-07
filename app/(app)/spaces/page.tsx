import { redirect } from "next/navigation";

import { continuationFromSearchParams } from "@/lib/auth/paths";
import { requireVerifiedSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { resolveEntrySpace } from "@/lib/onboarding";
import { spaceSectionPath } from "@/lib/spaces/paths";

/**
 * Authenticated entry: honor a validated Invite continuation, or open
 * Upcoming in the first listed Space.
 */
export default async function SpacesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [session, params] = await Promise.all([
    requireVerifiedSession(),
    searchParams,
  ]);
  const spaceId = await resolveEntrySpace(getDb(), session.user.id);
  const continuation = continuationFromSearchParams(params);

  redirect(continuation ?? spaceSectionPath(spaceId, "upcoming"));
}
