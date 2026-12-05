import type { ReactNode } from "react";

import {
  readCreatorTimeZone,
  requireVerifiedSession,
} from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { ensurePersonalSpace } from "@/lib/onboarding";

/**
 * App shell session gate. The first full page load ensures the Personal
 * Space. Client navigation does not run this layout again, so pages
 * re-check the session themselves. The sidebar list ensures again before
 * it queries, because this layout and that list render in parallel.
 */
export default async function AppLayout({
  children,
}: {
  children: ReactNode;
}) {
  const [session, timezone] = await Promise.all([
    requireVerifiedSession(),
    readCreatorTimeZone(),
  ]);
  await ensurePersonalSpace(getDb(), {
    userId: session.user.id,
    timezone,
  });
  return children;
}
