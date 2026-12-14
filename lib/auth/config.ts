import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { parseCookies } from "better-auth/cookies";
import { nextCookies } from "better-auth/next-js";

import { getDb, schema } from "@/lib/db/client";
import { resetPasswordFragmentUrl } from "@/lib/auth/paths";
import {
  sendPasswordResetEmail,
  sendVerificationEmail,
} from "@/lib/email/templates/auth-emails";
import { requireEnv } from "@/lib/env";
import { getConfiguredOAuthProviderIds } from "@/lib/auth/oauth";
import {
  assertPasswordPolicy,
  MIN_PASSWORD_LENGTH,
} from "@/lib/auth/password-policy";
import { ensurePersonalSpace } from "@/lib/onboarding";
import { TIMEZONE_COOKIE, normalizeTimeZone } from "@/lib/timezone";

/** Paths that set a new password (not sign-in). */
function passwordFromSetPath(ctx: {
  path: string;
  body?: Record<string, unknown> | null;
}): string | undefined {
  const body = ctx.body;
  if (!body) return undefined;

  if (ctx.path === "/sign-up/email") {
    return typeof body.password === "string" ? body.password : undefined;
  }

  if (
    ctx.path === "/reset-password" ||
    ctx.path === "/change-password" ||
    ctx.path === "/set-password"
  ) {
    return typeof body.newPassword === "string" ? body.newPassword : undefined;
  }

  return undefined;
}

// Better Auth degrades quietly when these are missing: an unset secret falls
// back to a published default outside production, and an unset base URL takes
// the origin from the request Host header - the same origin that ends up in
// verification and password-reset links.
const baseURL = requireEnv("BETTER_AUTH_URL", "http://localhost:3000");
const secret = requireEnv("BETTER_AUTH_SECRET");
const configuredOAuthProviders = getConfiguredOAuthProviderIds();
const trustedOrigins = [
  baseURL,
  ...(process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
].filter((origin, index, origins) => origins.indexOf(origin) === index);
const googleClientId = process.env.GOOGLE_CLIENT_ID;
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
const microsoftClientId = process.env.MICROSOFT_CLIENT_ID;
const microsoftClientSecret = process.env.MICROSOFT_CLIENT_SECRET;

/**
 * Database hooks receive the dispatch context, which carries request headers
 * but not `getCookie` (that exists only on the inner handler context).
 */
function timeZoneCookie(
  context: { headers?: Headers; request?: Request } | null,
): string | undefined {
  const header =
    context?.headers?.get("cookie") ?? context?.request?.headers.get("cookie");
  return header ? parseCookies(header).get(TIMEZONE_COOKIE) : undefined;
}

export const auth = betterAuth({
  baseURL,
  secret,
  database: drizzleAdapter(getDb(), { provider: "pg", schema }),
  rateLimit: {
    // Memory storage resets across Vercel instances. The table keeps the
    // sensitive endpoint limits shared across serverless invocations.
    storage: "database",
    // Pins Better Auth's built-in 3/60s special rules so they cannot silently regress.
    customRules: {
      "/request-password-reset": { window: 60, max: 3 },
      "/send-verification-email": { window: 60, max: 3 },
    },
  },
  // Prefix match on identifier. Password-reset rows are `reset-password:${token}`;
  // hashing them (SHA-256, unpadded base64url) keeps the bearer out of the table.
  // Other verification identifiers stay plain. No schema change.
  verification: {
    storeIdentifier: {
      default: "plain",
      overrides: {
        "email-verification": "hashed",
        "reset-password": "hashed",
      },
    },
  },
  trustedOrigins,
  // Encrypts provider access/refresh tokens with AES-256-GCM from
  // BETTER_AUTH_SECRET. No schema change; existing plaintext rows stay
  // readable until the account re-authenticates.
  account: {
    encryptOAuthTokens: true,
  },
  emailAndPassword: {
    enabled: true,
    // Spec §3: email/password users verify before they can use the app.
    requireEmailVerification: true,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    // A reset is how someone takes an account back, so it has to end whatever
    // sessions an attacker already holds.
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await sendPasswordResetEmail(user, resetPasswordFragmentUrl(url));
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      const password = passwordFromSetPath(ctx);
      if (password === undefined) return;

      try {
        assertPasswordPolicy(password);
      } catch (error) {
        if (error instanceof Error) {
          throw new APIError("BAD_REQUEST", { message: error.message });
        }
        throw error;
      }
    }),
  },
  databaseHooks: {
    account: {
      create: {
        after: async (data, context) => {
          // Better Auth marks OAuth users verified through the provider. Persist
          // that fact so app-gate requests do not need another account query.
          if (data.providerId === "credential" || !context) return;
          await context.context.internalAdapter.updateUser(data.userId, {
            emailVerified: true,
          });
        },
      },
    },
    // A failed ensure blocks this sign-in. The next sign-in runs the hook again.
    // Sessions exist only for verified users, so this does not check verification.
    session: {
      create: {
        before: async (session, context) => {
          await ensurePersonalSpace(getDb(), {
            userId: session.userId,
            timezone: normalizeTimeZone(timeZoneCookie(context)),
          });
        },
      },
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    // A blocked sign-in attempt gets a fresh link instead of a dead end.
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendVerificationEmail(user, url);
    },
  },
  socialProviders: {
    ...(configuredOAuthProviders.includes("google")
      ? {
          google: {
            clientId: googleClientId!,
            clientSecret: googleClientSecret!,
            prompt: "select_account",
          },
        }
      : {}),
    ...(configuredOAuthProviders.includes("microsoft")
      ? {
          microsoft: {
            clientId: microsoftClientId!,
            clientSecret: microsoftClientSecret!,
            // Personal and work accounts both sign in; households are not a tenant.
            tenantId: "common",
            prompt: "select_account",
          },
        }
      : {}),
  },
  // Must stay last: it writes Set-Cookie for Server Actions.
  plugins: [nextCookies()],
});
