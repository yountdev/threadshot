import { redditFetch } from "../../server/reddit.ts";
import { reply, redditRoute } from "../../server/redditRoute.ts";

const ACCOUNT_ID = /^t2_[a-z0-9]+$/i;
const MAX_IDS = 500;
const BATCH = 100;

// Profile pictures for a thread's authors, as { t2_id: url }.
export const POST = redditRoute(
  ({ ids }) => {
    if (!Array.isArray(ids) || ids.length > MAX_IDS) {
      return null;
    }
    return [
      ...new Set(ids.filter((id): id is string => typeof id === "string" && ACCOUNT_ID.test(id))),
    ];
  },
  async (ids, credentials) => {
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      batches.push(ids.slice(i, i + BATCH));
    }

    const icons: Record<string, string> = {};
    await Promise.all(
      batches.map(async (batch) => {
        const path = `/api/user_data_by_account_ids?ids=${batch.join(",")}`;
        const upstream = await redditFetch(path, credentials);
        if (!upstream.ok) {
          return;
        }
        const users = (await upstream.json()) as Record<string, { profile_img?: string; icon_img?: string }>;
        for (const [id, user] of Object.entries(users ?? {})) {
          const picture = user?.profile_img || user?.icon_img;
          if (picture?.startsWith("https://")) {
            icons[id] = picture.replaceAll("&amp;", "&");
          }
        }
      })
    );
    return reply(icons);
  }
);
