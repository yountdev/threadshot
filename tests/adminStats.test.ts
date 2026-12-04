import assert from "node:assert/strict";
import { test } from "node:test";

import {
  animatedSql,
  breakdownSql,
  clampDays,
  dailyExportsSql,
  describeFailure,
  funnelSql,
  isAdmin,
  outcomesSql,
  statsQueries,
} from "../src/server/adminStats.ts";

test("isAdmin matches only listed ids", () => {
  assert.equal(isAdmin("a", "a,b"), true);
  assert.equal(isAdmin("b", " a , b "), true);
  assert.equal(isAdmin("c", "a,b"), false);
  assert.equal(isAdmin(null, "a"), false);
  assert.equal(isAdmin("a", undefined), false);
  assert.equal(isAdmin("", ","), false);
});

test("range is limited to 7, 30 or 90 days", () => {
  assert.equal(clampDays("7"), 7);
  assert.equal(clampDays(90), 90);
  assert.equal(clampDays("365"), 30);
  assert.equal(clampDays(null), 30);
  assert.match(dailyExportsSql("ds", 5), /INTERVAL '30' DAY/);
  assert.match(dailyExportsSql("ds", "7"), /INTERVAL '7' DAY/);
});

test("dataset names are validated", () => {
  assert.throws(() => dailyExportsSql("a; DROP", 30));
  assert.throws(() => breakdownSql("Upper", 30));
  assert.throws(() => funnelSql("", 30));
  assert.doesNotThrow(() => statsQueries("threadshot_events_preview", 30));
});

test("every query weights by sample interval and never counts rows", () => {
  for (const sql of Object.values(statsQueries("threadshot_events", 30))) {
    assert.match(sql, /SUM\(_sample_interval \* double2\)/);
    assert.doesNotMatch(sql, /COUNT\(/i);
    assert.match(sql, /DAY\) > NOW\(\) - INTERVAL '30' DAY/);
  }
});

test("query filters", () => {
  assert.match(dailyExportsSql("d", 30), /toStartOfInterval\(timestamp, INTERVAL '1' DAY\)/);
  assert.match(dailyExportsSql("d", 30), /blob3 = 'ok'/);
  assert.doesNotMatch(outcomesSql("d", 30), /blob3 = 'ok'/);
  assert.match(animatedSql("d", 30), /index1 = 'animated'/);
  assert.match(funnelSql("d", 30), /!= 'sample'/);
});

test("failures read as plain sentences without raw API bodies", () => {
  assert.match(describeFailure(403), /Account Analytics Read/);
  assert.match(describeFailure(401), /ANALYTICS_READ_TOKEN/);
  assert.match(describeFailure(429), /rate limiting/);
  assert.match(describeFailure(503), /trouble/);
  assert.match(describeFailure(0), /Could not reach/);
  assert.match(describeFailure(200), /could not be read/);
  assert.match(describeFailure(400), /status 400/);
  const malformed = '{"success":false,"errors":[{"code":9106,"message":"Authentication failed (status: 400)"}]}';
  assert.match(describeFailure(400, malformed), /Account Analytics Read/);
  for (const status of [0, 200, 400, 401, 403, 429, 500]) {
    assert.doesNotMatch(describeFailure(status), /[{}]/);
  }
});
