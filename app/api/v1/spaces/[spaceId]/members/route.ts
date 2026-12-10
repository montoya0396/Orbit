import { requireApiSession } from "@/lib/rest-api/auth";
import { apiErrorResponse } from "@/lib/rest-api/errors";
import { readRouteParams } from "@/lib/rest-api/validation";
import { getDb } from "@/lib/db/client";
import { listMembers } from "@/lib/services/members/members";

import { spaceIdParamsSchema } from "@/app/api/v1/schema";

type MembersRouteContext = {
  params: Promise<{ spaceId: string }>;
};

export async function GET(
  request: Request,
  context: MembersRouteContext,
): Promise<Response> {
  try {
    const session = await requireApiSession(request);
    const { spaceId } = await readRouteParams(context, spaceIdParamsSchema);
    const members = await listMembers(getDb(), {
      userId: session.user.id,
      spaceId,
    });

    return Response.json(members);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
