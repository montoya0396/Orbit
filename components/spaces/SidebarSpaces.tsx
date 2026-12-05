import { readCreatorTimeZone } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { ensurePersonalSpace } from "@/lib/onboarding";
import { spaceLayoutPath, spaceSectionPath } from "@/lib/spaces/paths";
import { listSpaces } from "@/lib/services/spaces";

import { SpaceRailLinks } from "./SpaceRailLinks";

interface SidebarSpacesProps {
  userId: string;
}

/** Placeholder matching the list's height while the query streams. */
export function SidebarSpacesSkeleton() {
  return (
    <div className="flex flex-col gap-0.5" aria-hidden>
      <div className="px-2 pb-1.5 font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted">
        Spaces
      </div>
      {[0, 1].map((row) => (
        <div key={row} className="flex items-center gap-2.5 px-1.5 py-2">
          <div className="size-[1.65rem] shrink-0 animate-pulse rounded-full border-[1.5px] border-line bg-panel" />
          <div className="h-4 w-3/4 animate-pulse rounded bg-panel" />
        </div>
      ))}
    </div>
  );
}

/**
 * The sidebar's Spaces list, streamed separately: only this block needs the
 * listSpaces query, so nothing else in the layout should wait for it.
 * Rendered inside <Suspense> by the `(active)` layout and passed down as a
 * plain prop, because server components cannot live inside client-component
 * trees.
 *
 * Layouts render in parallel, so this list ensures the Personal Space before
 * querying. The app shell's ensure can still be in flight, and a direct Space
 * URL would otherwise paint the household alone.
 */
export async function SidebarSpaces({ userId }: SidebarSpacesProps) {
  const db = getDb();
  await ensurePersonalSpace(db, {
    userId,
    timezone: await readCreatorTimeZone(),
  });
  const spaces = await listSpaces(db, userId);

  return (
    <SpaceRailLinks
      title="Spaces"
      items={spaces.map((space) => ({
        key: space.id,
        href: spaceSectionPath(space.id, "upcoming"),
        label: space.name,
        // Stay highlighted on every section of the Space, not just Upcoming.
        activePrefix: spaceLayoutPath(space.id),
      }))}
    />
  );
}
