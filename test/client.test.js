import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { fetchTrendingNow } from "../src/client.js";

function response(text, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return text;
    }
  };
}

async function fixtureFetch() {
  const fixture = await readFile(new URL("./fixtures/batchexecute.txt", import.meta.url), "utf8");
  return response(fixture);
}

// Regression anchor: without new options the envelope must keep exactly the
// pre-includeRaw key set — no `raw` key may appear by default.
test("default envelope key set is unchanged (no raw key)", async () => {
  const output = await fetchTrendingNow({ geo: "US", hours: 48, fetchImpl: fixtureFetch });
  assert.deepEqual(Object.keys(output), [
    "observed_at", "geo", "hours", "category", "status", "sort",
    "source", "fetch_status", "source_url", "error", "items"
  ]);
  assert.equal(output.fetch_status, "success");
});

test("includeRaw attaches the pre-normalization payload on the google path", async () => {
  const output = await fetchTrendingNow({ geo: "US", hours: 48, includeRaw: true, fetchImpl: fixtureFetch });
  assert.ok("raw" in output);
  assert.ok(Array.isArray(output.raw));
  // The raw payload carries the row list the items were normalized from.
  assert.ok(JSON.stringify(output.raw).includes("mars eclipse"));
});

test("includeRaw carries raw: null on the failure path for shape consistency", async () => {
  const output = await fetchTrendingNow({
    geo: "US",
    hours: 48,
    includeRaw: true,
    fallback: "none",
    fetchImpl: async () => response("nope", 500)
  });
  assert.equal(output.fetch_status, "manual_review_required");
  assert.equal(output.raw, null);
});

test('limit "all" returns the full fixture pool', async () => {
  const limited = await fetchTrendingNow({ geo: "US", hours: 48, limit: 1, fetchImpl: fixtureFetch });
  const all = await fetchTrendingNow({ geo: "US", hours: 48, limit: "all", fetchImpl: fixtureFetch });
  assert.equal(limited.items.length, 1);
  assert.equal(all.items.length, 2);
});

test("fetchTrendingNews resolves refs into articles via w4opAf", async () => {
  const { fetchTrendingNews } = await import("../src/client.js");
  const articles = [[
    "Sample headline", "https://example.com/a", "Example News", [1783136810],
    "https://example.com/thumb.jpg"
  ]];
  const inner = JSON.stringify([articles]);
  const body = `)]}'\n\n[["wrb.fr","w4opAf",${JSON.stringify(inner)},null,null,null,"generic"]]`;
  let requestedUrl = "";
  const result = await fetchTrendingNews(
    [{ id: 4704319673, lang: "en", geo: "US" }],
    { fetchImpl: async (url) => { requestedUrl = String(url); return response(body); } }
  );
  assert.ok(requestedUrl.includes("rpcids=w4opAf"));
  assert.deepEqual(result, [{
    title: "Sample headline",
    url: "https://example.com/a",
    source: "Example News",
    published_at: new Date(1783136810 * 1000).toISOString(),
    publish_timestamp: 1783136810,
    thumbnail_url: "https://example.com/thumb.jpg"
  }]);
});

test("fetchTrendingNews returns [] for empty refs without fetching", async () => {
  const { fetchTrendingNews } = await import("../src/client.js");
  assert.deepEqual(await fetchTrendingNews([], { fetchImpl: async () => { throw new Error("no"); } }), []);
});

test("fetchTrendingNow parses inline SSR ds:0 HTML payload (US & JP)", async () => {
  const html = `<html><script>AF_initDataCallback({key: 'ds:1', hash: '1', data:["United States"]});</script><script>AF_initDataCallback({key: 'ds:0', hash: '2', data:[null,[["meta glasses [2026]",null,"US",[1798122000],null,null,20000,null,75,["ray ban \\"meta\\" glasses"],[16],[],null],["iphone 18e",null,"JP",[1798122000],null,null,20000,null,1000,["アップル iphone 18e"],[18],[],null]]], sideChannel: {}});</script></html>`;
  let requestedUrl = "";
  const output = await fetchTrendingNow({
    geo: "US",
    hours: 48,
    category: "shopping",
    fetchImpl: async (url) => {
      requestedUrl = String(url);
      return response(html);
    }
  });
  assert.ok(requestedUrl.includes("trends.google.com/trending?"));
  assert.equal(output.fetch_status, "success");
  assert.equal(output.items.length, 1);
  assert.equal(output.items[0].query, "meta glasses [2026]");
  assert.deepEqual(output.items[0].trend_breakdown, ['ray ban "meta" glasses']);
});

test("fetchTrendingNow throws/fails on wrb.fr null error [7] or empty ds:0 raw pool", async () => {
  const err7 = `)]}'\n\n[["wrb.fr","i0OFE",null,null,null,[7],"generic"]]`;
  const out1 = await fetchTrendingNow({
    geo: "US",
    hours: 48,
    fallback: "none",
    fetchImpl: async () => response(err7)
  });
  assert.equal(out1.fetch_status, "manual_review_required");
  assert.match(out1.error, /code \[7\]/u);

  const emptyDs0 = `<script>AF_initDataCallback({key: 'ds:0', hash: '2', data:[null,[]]});</script>`;
  const out2 = await fetchTrendingNow({
    geo: "US",
    hours: 48,
    fallback: "none",
    fetchImpl: async () => response(emptyDs0)
  });
  assert.equal(out2.fetch_status, "manual_review_required");
  assert.match(out2.error, /0 raw rows/u);
});

test("fetchTrendingNow parses HTML even when inline JS mentions \"wrb.fr\"", async () => {
  const html = `<!doctype html><html><script>const rpcTag = "wrb.fr";</script><script>AF_initDataCallback({key: 'ds:0', hash: '2', data:[null,[["sony xm6",null,"US",[1798122000],null,null,50000,null,200,[],[18],[]]]]});</script></html>`;
  const out = await fetchTrendingNow({
    geo: "US",
    hours: 48,
    fallback: "none",
    fetchImpl: async () => response(html)
  });
  assert.equal(out.fetch_status, "success");
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].query, "sony xm6");
});

test("fetchTrendingNow allows empty post-filter result when raw pool is non-empty", async () => {
  const html = `<script>AF_initDataCallback({key: 'ds:0', hash: '2', data:[null,[["sports event",null,"US",[1798122000],null,null,50000,null,200,[],[17],[]]]]});</script>`;
  const out = await fetchTrendingNow({
    geo: "US",
    hours: 48,
    category: "technology",
    fallback: "none",
    fetchImpl: async () => response(html)
  });
  assert.equal(out.fetch_status, "success");
  assert.equal(out.items.length, 0);
});
