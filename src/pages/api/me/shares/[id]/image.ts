import type { APIRoute } from "astro";

import { nowMs, requireUser } from "../../../../../server/accounts";
import { limitVisitor } from "../../../../../server/edge";
import { shareStore } from "../../../../../server/shares";
import { handleShareImageUpload, type UploadDb, type UploadStore } from "../../../../../server/shareUpload";

// The images for a link just made. Every part after the first comes first,
// each with ?part=N while the link waits; the first comes last and puts the
// link live, once all the others are there.
export const PUT: APIRoute = async (context) => {
  const auth = await requireUser(context);
  if (auth instanceof Response) {
    return auth;
  }
  return handleShareImageUpload(
    {
      db: auth.db as unknown as UploadDb,
      userId: auth.userId,
      store: shareStore() as unknown as UploadStore | null,
      limit: (name, key) => limitVisitor(name, context, key),
      now: nowMs,
    },
    context.params.id,
    context.url,
    context.request
  );
};
