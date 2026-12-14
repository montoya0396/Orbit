"use client";

import {
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";

import { authFieldInputClass } from "./AuthField";
import { PasswordChecklist } from "./PasswordChecklist";
import { useAuthTheme } from "./use-auth-theme";

function EyeIcon({ open }: { open: boolean }) {
  if (open) {
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3 3l18 18" />
        <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
        <path d="M9.9 5.1A10.5 10.5 0 0 1 12 5c5 0 9.3 3.1 11 7.5a11.8 11.8 0 0 1-2.2 3.3" />
        <path d="M6.7 6.7A11.7 11.7 0 0 0 1 12.5C2.7 16.9 7 20 12 20a10.4 10.4 0 0 0 4.4-1" />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M1 12.5C2.7 8.1 7 5 12 5s9.3 3.1 11 7.5C21.3 16.9 17 20 12 20S2.7 16.9 1 12.5Z" />
      <circle cx="12" cy="12.5" r="3" />
    </svg>
  );
}

type PasswordFieldProps = {
  label: string;
  /** When set, shows the live policy checklist under the field. */
  showChecklist?: boolean;
  /** Extra content under the field (used when not showing the checklist). */
  hint?: ReactNode;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "type">;

export function PasswordField({
  label,
  showChecklist = false,
  hint,
  id,
  value,
  defaultValue,
  onChange,
  className,
  ...input
}: PasswordFieldProps) {
  const theme = useAuthTheme();
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [visible, setVisible] = useState(false);
  const [uncontrolled, setUncontrolled] = useState(
    () => String(defaultValue ?? ""),
  );

  const isControlled = value !== undefined;
  const passwordValue = isControlled ? String(value) : uncontrolled;

  return (
    <div className="flex flex-col gap-1.5">
      <label
        htmlFor={inputId}
        className="font-mono text-[0.6rem] uppercase tracking-widest text-(--auth-muted)"
      >
        {label}
      </label>
      <div className="relative">
        <input
          {...input}
          id={inputId}
          type={visible ? "text" : "password"}
          value={isControlled ? value : undefined}
          defaultValue={isControlled ? undefined : defaultValue}
          onChange={(event) => {
            if (!isControlled) {
              setUncontrolled(event.target.value);
            }
            onChange?.(event);
          }}
          className={[
            authFieldInputClass[theme],
            "w-full",
            theme === "burner" ? "pr-8" : "pr-10",
            className,
          ]
            .filter(Boolean)
            .join(" ")}
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          // Avoid aria-label text that substring-matches the field label
          // ("Password"), so getByLabel("Password") targets the input only.
          aria-label={visible ? "Hide characters" : "Show characters"}
          aria-controls={inputId}
          aria-pressed={visible}
          className={[
            "absolute top-1/2 flex size-8 -translate-y-1/2 items-center justify-center text-(--auth-muted) hover:text-(--auth-ink)",
            theme === "burner" ? "right-0" : "right-2",
          ].join(" ")}
        >
          <EyeIcon open={visible} />
        </button>
      </div>
      {showChecklist ? (
        <PasswordChecklist password={passwordValue} />
      ) : hint ? (
        <span className="text-[0.75rem] text-(--auth-muted)">{hint}</span>
      ) : null}
    </div>
  );
}
