import type { ReactNode } from "react";

import { requireVerifiedSession } from "@/lib/auth/session";

/**
 * App shell session gate. The Personal Space is created at sign-in. Pages
 * re-check the session themselves because a layout does not re-render on
 * client navigation.
 */
export default async function AppLayout({
  children,
}: {
  children: ReactNode;
}) {
  await requireVerifiedSession();
  return children;
}
