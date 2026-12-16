import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { LandingPage } from "@/components/landing/LandingPage";
import { LANDING_DESCRIPTION } from "@/components/landing/meta";
import { resolveAppAccess } from "@/lib/auth/access";
import {
  continuationFromSearchParams,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  VERIFY_EMAIL_PATH,
  verifyEmailPath,
  withContinuation,
} from "@/lib/auth/paths";
import { getAppSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { resolveEntrySpace } from "@/lib/onboarding";
import { spaceSectionPath } from "@/lib/spaces/paths";

export const metadata: Metadata = {
  referrer: "no-referrer",
  title: "Orbit",
  description: LANDING_DESCRIPTION,
};

/**
 * Public marketing entry at `/`. Guests and verified sessions both see the
 * marketing landing; verified CTAs enter the app via resolveEntrySpace → Upcoming.
 * Invite continuations still redirect. Unverified sessions go to email
 * verification.
 */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getAppSession();
  const access = resolveAppAccess({ session });
  const params = await searchParams;
  const continuation = continuationFromSearchParams(params);

  if (!access.allowed) {
    if (access.redirectTo === VERIFY_EMAIL_PATH && session) {
      redirect(verifyEmailPath(session.user.email, continuation));
    }

    return (
      <LandingPage
        signUpHref={withContinuation(SIGN_UP_PATH, continuation)}
        signInHref={withContinuation(SIGN_IN_PATH, continuation)}
      />
    );
  }

  const spaceId = await resolveEntrySpace(getDb(), access.session.user.id);
  if (continuation) redirect(continuation);

  return (
    <LandingPage enterHref={spaceSectionPath(spaceId, "upcoming")} />
  );
}
