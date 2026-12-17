/**
 * Person name on Task / Monthly rows. Assignees are secondary text: muted,
 * sentence case, and mono under the title. Dates stay mono uppercase.
 */
export function AssigneeName({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <span
      className={[
        "max-w-[7.5rem] shrink-0 truncate font-mono text-[0.78rem] text-muted",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {name}
    </span>
  );
}
