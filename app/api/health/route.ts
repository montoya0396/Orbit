import { sql } from "drizzle-orm";

import { getDb } from "@/lib/db/client";

/** Unauthenticated readiness check for deploy smoke. Not part of `/api/v1`. */
export async function GET(): Promise<Response> {
  await getDb().execute(sql`select 1`);
  return Response.json({ ok: true });
}
