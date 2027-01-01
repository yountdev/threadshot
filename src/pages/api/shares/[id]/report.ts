import type { APIRoute } from "astro";

import { database, nowMs, passesTurnstile, unavailable } from "../../../../server/accounts";
import { randomToken } from "../../../../server/authCore";
import { limitVisitor, visitorOf } from "../../../../server/edge";
import { fail, json, readJson } from "../../../../server/http";
import { isSameOrigin } from "../../../../server/sameOrigin";
import { reporterKey, shareStore } from "../../../../server/shares";
import { quarantineShareImages, shouldQuarantineReport } from "../../../../server/shareAdminCore";
import {
  cleanReportDetails,
  HOLD_AFTER_REPORTS,
  HOLD_AT_ONCE,
  isReportReason,
  isShareId,
  LIVE_STATUSES,
  partCount,
} from "../../../../server/sharesCore";

// Anyone with the link can report it, no account needed. Once a review has
// put a link back up, one report can't hide it again; it takes several. Turnstile and a
// per-address limit keep scripts out; the same person counts once per link.
export const POST: APIRoute = async (context) => {
  if (!isSameOrigin(context.request, context.url)) {
    return fail(403, "Cross-site requests are not allowed.");
  }
  const id = context.params.id;
  const db = database();
  if (!isShareId(id)) {
    return fail(404, "That link isn't up any more.");
  }
  if (!db) {
    return unavailable();
  }
  if ((await limitVisitor("REPORT_LIMIT", context)) > 0) {
    return fail(429, "Too many reports at once. Try again in a minute.");
  }
  const body = await readJson(context.request);
  if (body instanceof Response) {
    return body;
  }
  if (!isReportReason(body.reason)) {
    return fail(400, "Choose what the problem is.");
  }
  const visitor = visitorOf(context);
  if (!(await passesTurnstile(body.token, visitor === "unknown" ? null : visitor))) {
    return fail(400, "The check that you're a person didn't finish. Try again.");
  }
  const reason = body.reason;
  const details = cleanReportDetails(body.details);
  const now = nowMs();
  try {
    const share = await db
      .prepare(
        `SELECT status, parts, quarantined FROM shares WHERE id = ? AND status IN ${LIVE_STATUSES} AND expires_at > ?`
      )
      .bind(id, now)
      .first<{ status: string; parts: number; quarantined: number }>();
    if (!share) {
      return fail(404, "That link isn't up any more.");
    }
    const reporter = await reporterKey(visitor, id);
    // A repeat from the same person changes nothing, but still says thanks.
    const [inserted] = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO share_reports (id, share_id, created_at, reason, details, reporter)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(randomToken(12), id, now, reason, details, reporter),
      db
        .prepare(
          `UPDATE shares SET
             reports = (SELECT COUNT(*) FROM share_reports WHERE share_id = ?1 AND resolved_at IS NULL),
             status = CASE WHEN status = 'live' AND (
               EXISTS (SELECT 1 FROM share_reports WHERE share_id = ?1 AND resolved_at IS NULL AND reason = 'child-safety')
               OR (restored_at IS NULL AND EXISTS (SELECT 1 FROM share_reports WHERE share_id = ?1 AND resolved_at IS NULL AND reason IN (SELECT value FROM json_each(?2))))
               OR (SELECT COUNT(*) FROM share_reports WHERE share_id = ?1 AND resolved_at IS NULL) >= ?3)
               THEN 'held' ELSE status END
           WHERE id = ?1 AND status IN ${LIVE_STATUSES}`
        )
        .bind(id, JSON.stringify(HOLD_AT_ONCE), HOLD_AFTER_REPORTS),
    ]);
    if (shouldQuarantineReport(reason, inserted?.meta?.changes, share.quarantined)) {
      // Quarantine into held/ so the 32-day shares/ lifecycle rule cannot delete
      // reported evidence before review. Any partial failure is repaired by the
      // nightly cleanupShares backfill.
      try {
        const allHeld = await quarantineShareImages(shareStore(), id, partCount(share.parts));
        if (allHeld) {
          await db.prepare("UPDATE shares SET quarantined = 1 WHERE id = ?").bind(id).run();
        }
      } catch (error) {
        console.error("child-safety quarantine failed", error);
      }
    }
    return json({ reported: true });
  } catch {
    return unavailable();
  }
};
