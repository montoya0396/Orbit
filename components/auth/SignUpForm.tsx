"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { authClient, NETWORK_ERROR_MESSAGE } from "@/lib/auth/client";
import { authCallbackUrl, verifyEmailPath } from "@/lib/auth/paths";
import { passwordMeetsPolicy } from "@/lib/auth/password-policy";

import { FormMessage } from "@/components/auth/kit/FormMessage";
import { Field } from "@/components/auth/kit/AuthField";
import { PasswordField } from "@/components/auth/kit/PasswordField";
import { SubmitButton } from "@/components/auth/kit/AuthSubmitButton";

export function SignUpForm({
  continuation = null,
}: {
  continuation?: string | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const callbackURL = authCallbackUrl(continuation);
  const canSubmit = passwordMeetsPolicy(password);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    const nextPassword = String(form.get("password") ?? "");

    if (!passwordMeetsPolicy(nextPassword)) {
      setError("Choose a password that meets every requirement.");
      return;
    }

    setPending(true);
    setError(null);

    try {
      const { error: failure } = await authClient.signUp.email({
        name: String(form.get("name") ?? "").trim(),
        email,
        password: nextPassword,
        callbackURL,
      });

      setPending(false);

      if (failure) {
        setError(failure.message ?? "Could not create that account.");
        return;
      }

      // No session yet: the address has to be verified first (spec §3).
      router.push(verifyEmailPath(email, continuation));
    } catch {
      setPending(false);
      setError(NETWORK_ERROR_MESSAGE);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
      <Field label="Name" name="name" autoComplete="name" required />
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        required
      />
      <PasswordField
        label="Password"
        name="password"
        autoComplete="new-password"
        required
        showChecklist
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      {error ? <FormMessage>{error}</FormMessage> : null}
      <SubmitButton
        pending={pending}
        disabled={!canSubmit}
        pendingLabel="Creating account…"
      >
        Create account
      </SubmitButton>
    </form>
  );
}
