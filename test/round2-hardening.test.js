import assert from "node:assert/strict";
import test from "node:test";

import { applyFiltersAndSort } from "../src/filter.js";
import { fetchText } from "../src/http.js";
import { isoFromTimestamp, normalizeTrendingRow, timestampFromList } from "../src/normalize.js";
import { normalizeFetchOptions } from "../src/options.js";
import { fetchTrendingRss } from "../src/rss.js";

test("applyFiltersAndSort recency falls back to rss_pub_date when start_timestamp is null", () => {
  const items = [
    { query: "older", start_timestamp: null, started_at: null, rss_pub_date: "Mon, 01 Jul 2026 08:00:00 GMT", categories: [] },
    { query: "newer", start_timestamp: null, started_at: null, rss_pub_date: "Mon, 01 Jul 2026 12:00:00 GMT", categories: [] }
  ];
  const sorted = applyFiltersAndSort(items, { sort: "recency" });
  assert.deepEqual(sorted.map((item) => item.query), ["newer", "older"]);
});

test("fetchText retries mid-body stream errors under the retries budget", async () => {
  let attempts = 0;
  const delays = [];
  const text = await fetchText("https://example.test/stream", {
    retries: 1,
    sleep: async (ms) => { delays.push(ms); },
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: true,
          status: 200,
          async text() {
            throw new Error("socket hang up mid-body");
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async text() {
          return "recovered";
        }
      };
    }
  });
  assert.equal(text, "recovered");
  assert.equal(attempts, 2);
  assert.deepEqual(delays, [1000]);
});

test("fetchTrendingRss rejects HTTP 200 HTML consent/CAPTCHA pages instead of returning 0 items", async () => {
  await assert.rejects(
    () => fetchTrendingRss({
      geo: "US",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async text() {
          return "<!doctype html><html><body>Before you continue to Google</body></html>";
        }
      })
    }),
    /did not contain an RSS feed/u
  );
});

test("normalizeFetchOptions rejects empty strings and non-integer timeoutMs", () => {
  assert.throws(() => normalizeFetchOptions({ limit: "" }), /--limit/u);
  assert.throws(() => normalizeFetchOptions({ limit: "   " }), /--limit/u);
  assert.throws(() => normalizeFetchOptions({ retries: "" }), /--retries/u);
  assert.throws(() => normalizeFetchOptions({ hours: "" }), /--hours/u);
  assert.throws(() => normalizeFetchOptions({ timeoutMs: "" }), /--timeout-ms/u);
  assert.throws(() => normalizeFetchOptions({ timeoutMs: 1.5 }), /--timeout-ms must be a positive integer/u);
  assert.equal(normalizeFetchOptions({ timeoutMs: 1.5 }, { validate: false }).timeoutMs, 30000);
});

test("timestampFromList and isoFromTimestamp guard [null] and out-of-range timestamps", () => {
  assert.equal(timestampFromList([null]), null);
  assert.equal(timestampFromList([""]), null);
  assert.equal(isoFromTimestamp(1e20), null);
  assert.equal(isoFromTimestamp(""), null);

  const row = [
    "active trend", null, "US", [1798122000], [null], null, 10000, null, 50, [], [18], [], "active trend"
  ];
  const item = normalizeTrendingRow(row, { position: 1, geo: "US", hours: 48 });
  assert.equal(item.end_timestamp, null);
  assert.equal(item.active, true);

  const overflowRow = [
    "overflow ts", null, "US", [1e20], null, null, 10000, null, 50, [], [18], [], "overflow ts"
  ];
  const overflowItem = normalizeTrendingRow(overflowRow, { position: 2, geo: "US", hours: 48 });
  assert.equal(overflowItem.started_at, null);
});
