"use client";

import { evaluatePassword } from "@/lib/auth/password-policy";

export function PasswordChecklist({ password }: { password: string }) {
  const rules = evaluatePassword(password);

  return (
    <ul className="mt-0.5 flex flex-col gap-1" aria-live="polite">
      {rules.map((rule) => (
        <li
          key={rule.id}
          className={[
            "flex items-start gap-2 font-mono text-[0.68rem] leading-snug tracking-wide",
            rule.met ? "text-(--auth-ink)" : "text-(--auth-muted)",
          ].join(" ")}
        >
          <span
            aria-hidden="true"
            className={[
              "mt-[0.22rem] size-[0.5rem] shrink-0 border-[1.5px] border-current",
              rule.met ? "bg-current" : "bg-transparent",
            ].join(" ")}
          />
          <span>
            <span className="sr-only">{rule.met ? "Met: " : "Not met: "}</span>
            {rule.label}
          </span>
        </li>
      ))}
    </ul>
  );
}
