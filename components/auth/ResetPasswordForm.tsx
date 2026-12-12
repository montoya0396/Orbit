"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";

import { authClient, NETWORK_ERROR_MESSAGE } from "@/lib/auth/client";
import { FORGOT_PASSWORD_PATH, SIGN_IN_PATH } from "@/lib/auth/paths";
import { passwordMeetsPolicy } from "@/lib/auth/password-policy";
import { AuthLink } from "@/components/auth/kit/AuthLink";
import { FormMessage } from "@/components/auth/kit/FormMessage";
import { PasswordField } from "@/components/auth/kit/PasswordField";
import { SubmitButton } from "@/components/auth/kit/AuthSubmitButton";

function createResetTokenStore() {
  let token: string | null = null;
  let initialized = false;

  return {
    getSnapshot() {
      if (!initialized && typeof window !== "undefined") {
        token = new URLSearchParams(window.location.hash.slice(1)).get("token");
        initialized = true;
      }
      return token;
    },
    getServerSnapshot: () => null,
    subscribe(listener: () => void) {
      const onHashChange = () => {
        token = new URLSearchParams(window.location.hash.slice(1)).get("token");
        initialized = true;
        window.history.replaceState(null, "", window.location.pathname);
        listener();
      };
      window.addEventListener("hashchange", onHashChange);
      return () => window.removeEventListener("hashchange", onHashChange);
    },
    scrubUrl() {
      window.history.replaceState(null, "", window.location.pathname);
    },
  };
}

export function ResetPasswordForm() {
  const router = useRouter();
  const resetTokenStore = useMemo(() => createResetTokenStore(), []);
  const token = useSyncExternalStore(
    resetTokenStore.subscribe,
    resetTokenStore.getSnapshot,
    resetTokenStore.getServerSnapshot,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const canSubmit =
    passwordMeetsPolicy(password) && password === confirm && confirm.length > 0;

  useEffect(() => {
    // Keep the bearer token in the external store only. It never enters a
    // request for the page, browser history, referrer, or a copied URL.
    resetTokenStore.scrubUrl();
  }, [resetTokenStore]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    const form = new FormData(event.currentTarget);
    const nextPassword = String(form.get("password") ?? "");
    const nextConfirm = String(form.get("confirm") ?? "");

    if (nextPassword !== nextConfirm) {
      setError("Those passwords do not match.");
      return;
    }

    if (!passwordMeetsPolicy(nextPassword)) {
      setError("Choose a password that meets every requirement.");
      return;
    }

    setPending(true);
    setError(null);

    try {
      const { error: failure } = await authClient.resetPassword({
        newPassword: nextPassword,
        token,
      });

      setPending(false);

      if (failure) {
        setError(failure.message ?? "That reset link is no longer valid.");
        return;
      }

      router.push(SIGN_IN_PATH);
    } catch {
      setPending(false);
      setError(NETWORK_ERROR_MESSAGE);
    }
  }

  if (!token) {
    return (
      <div className="flex flex-col gap-3">
        <FormMessage>That reset link is missing or expired.</FormMessage>
        <AuthLink href={FORGOT_PASSWORD_PATH}>Send a new one</AuthLink>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
      <PasswordField
        label="New password"
        name="password"
        autoComplete="new-password"
        required
        showChecklist
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      <PasswordField
        label="Confirm password"
        name="confirm"
        autoComplete="new-password"
        required
        value={confirm}
        onChange={(event) => setConfirm(event.target.value)}
      />
      {error ? <FormMessage>{error}</FormMessage> : null}
      <SubmitButton
        pending={pending}
        disabled={!canSubmit}
        pendingLabel="Saving…"
      >
        Set new password
      </SubmitButton>
    </form>
  );
}
