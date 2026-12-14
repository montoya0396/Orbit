"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { authClient, NETWORK_ERROR_MESSAGE } from "@/lib/auth/client";
import { APP_PATH } from "@/lib/auth/paths";
import { passwordMeetsPolicy } from "@/lib/auth/password-policy";

import { FormMessage } from "@/components/auth/kit/FormMessage";
import { PasswordField } from "@/components/auth/kit/PasswordField";
import { SubmitButton } from "@/components/auth/kit/AuthSubmitButton";

const ERROR_MESSAGES: Record<string, string> = {
  INVALID_PASSWORD: "That current password is not correct.",
  CREDENTIAL_ACCOUNT_NOT_FOUND:
    "This account signs in with Google or Microsoft, so there is no password to change.",
};

export function ChangePasswordForm() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const canSubmit =
    passwordMeetsPolicy(password) && password === confirm && confirm.length > 0;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const currentPassword = String(form.get("currentPassword") ?? "");
    const newPassword = String(form.get("password") ?? "");
    const nextConfirm = String(form.get("confirm") ?? "");

    if (newPassword !== nextConfirm) {
      setError("Those passwords do not match.");
      return;
    }

    if (!passwordMeetsPolicy(newPassword)) {
      setError("Choose a password that meets every requirement.");
      return;
    }

    setPending(true);
    setError(null);

    try {
      const { error: failure } = await authClient.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
      });

      if (!failure) {
        router.replace(APP_PATH);
        return;
      }

      setPending(false);
      setError(
        (failure.code && ERROR_MESSAGES[failure.code]) ??
          failure.message ??
          "Could not change your password.",
      );
    } catch {
      setPending(false);
      setError(NETWORK_ERROR_MESSAGE);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
      <PasswordField
        label="Current password"
        name="currentPassword"
        autoComplete="current-password"
        required
      />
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
        label="Confirm new password"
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
        Change password
      </SubmitButton>
    </form>
  );
}
