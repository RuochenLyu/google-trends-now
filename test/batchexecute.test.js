import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  parseBatchexecuteResponse,
  parseTrendingPagePayload,
  trendingRowsFromPayload
} from "../src/batchexecute.js";
import { normalizeTrendingRow } from "../src/normalize.js";

test("parses batchexecute fixture and normalizes rows", async () => {
  const fixture = await readFile(new URL("./fixtures/batchexecute.txt", import.meta.url), "utf8");
  const payload = parseBatchexecuteResponse(fixture);
  const rows = trendingRowsFromPayload(payload);
  assert.equal(rows.length, 2);

  const item = normalizeTrendingRow(rows[0], { position: 1, geo: "US", hours: 48 });
  assert.equal(item.query, "mars eclipse");
  assert.equal(item.search_volume, 50000);
  assert.equal(item.search_volume_label, "50000+");
  assert.equal(item.active, true);
  assert.deepEqual(item.categories, [
    { id: 18, name: "Technology" },
    { id: 15, name: "Science" }
  ]);
  assert.match(item.explore_url, /q=mars\+eclipse/u);
});

test("throws when requested RPC id is absent", () => {
  assert.throws(
    () => parseBatchexecuteResponse("[[\"wrb.fr\",\"other\",\"[]\"]]"),
    /did not include i0OFE/u
  );
});

test("parses a length-prefixed (chunked) batchexecute body", () => {
  const inner = JSON.stringify([null, [["x", null, "US", [1], null, null, 7, null, 1, [], [18], [], "x"]]]);
  const entry = JSON.stringify([["wrb.fr", "i0OFE", inner, null, null, null, "generic"]]);
  const body = `)]}'\n\n1234\n${entry}\n42\n${JSON.stringify([["di", 1]])}`;
  const rows = trendingRowsFromPayload(parseBatchexecuteResponse(body));
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], "x");
});

test("parseBatchexecuteResponse throws on wrb.fr error/null payload", () => {
  const err7 = `)]}'\n\n[["wrb.fr","i0OFE",null,null,null,[7],"generic"]]`;
  assert.throws(() => parseBatchexecuteResponse(err7), /empty\/error payload \(code \[7\]\)/u);
});

test("parseTrendingPagePayload extracts ds:0 array and rejects missing/cross-script blocks", () => {
  const html = `<script>AF_initDataCallback({key: 'ds:1', data:["US"]});</script><script>AF_initDataCallback({key: 'ds:0', hash: '2', data:[null,[["meta glasses",null,"US",[1798122000],null,null,20000,null,75,["ray ban [meta]"],[16],[]]]]});</script>`;
  const payload = parseTrendingPagePayload(html);
  const rows = trendingRowsFromPayload(payload);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], "meta glasses");

  const broken = `<script>AF_initDataCallback({key: 'ds:0', hash: '2'});</script><script>AF_initDataCallback({key: 'ds:2', data:[1,2]});</script>`;
  assert.throws(() => parseTrendingPagePayload(broken), /did not contain data array/u);

  // Same-script cross-callback isolation: ds:0 with data:null must NEVER read ds:1's data array in the same <script>
  const sameScript = `<script>AF_initDataCallback({key:'ds:0',data:null});AF_initDataCallback({key:'ds:1',data:[null,[["Sony WH-1000XM6",null,"JP"]]]});</script>`;
  assert.throws(() => parseTrendingPagePayload(sameScript), /did not contain data array/u);

  // Reordered object properties ({ hash, key, data } or { data, key }) and fake nested key strings
  const reordered = `<script>AF_initDataCallback({hash: '1', key: 'ds:1', data: ["key: 'ds:0'"]});AF_initDataCallback({hash: '2', data: [null,[["sony xm6",null,"US"]]], key: 'ds:0'});</script>`;
  const reorderedRows = trendingRowsFromPayload(parseTrendingPagePayload(reordered));
  assert.equal(reorderedRows.length, 1);
  assert.equal(reorderedRows[0][0], "sony xm6");
});

test("parseTrendingPagePayload skips comments, strings, templates, regexes, empty ds:0, and rejects truncated callbacks", () => {
  // Comment and string spoofs before real ds:0 callback
  const spoofed = `<script>
    /* AF_initDataCallback({key:'ds:0', data:[null,[["fake-comment",null,"US"]]]}); */
    // AF_initDataCallback({key:'ds:0', data:[null,[["fake-line",null,"US"]]]});
    const txt = "AF_initDataCallback({key:'ds:0', data:[null,[['fake-str',null,'US']]]})";
    const tpl = \`AF_initDataCallback({key:'ds:0', data:[null,[["fake-tpl",null,"US"]]]})\`;
    AF_initDataCallback({
      key: 'ds:0',
      sideChannel: { re: /[}]/g, note: "a}b" },
      data: [null, [["real item", null, "US", [1798122000], null, null, 20000, null, 75, [], [18], []]]]
    });
  </script>`;
  const rows = trendingRowsFromPayload(parseTrendingPagePayload(spoofed));
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], "real item");

  // Earlier empty ds:0 (data: null) does not abort scanning a later valid ds:0 callback
  const secondValid = `<script>AF_initDataCallback({key:'ds:0', data:null});</script><script>AF_initDataCallback({key:'ds:0', data:[null,[["second ds0",null,"US"]]]});</script>`;
  assert.equal(trendingRowsFromPayload(parseTrendingPagePayload(secondValid))[0][0], "second ds0");

  // Truncated callback missing closing }) must throw instead of accepting partial data
  const truncatedBrace = `<script>AF_initDataCallback({key:'ds:0', data:[null,[["cut",null,"US"]]]</script>`;
  assert.throws(() => parseTrendingPagePayload(truncatedBrace), /truncated or malformed/u);

  const truncatedParen = `<script>AF_initDataCallback({key:'ds:0', data:[null,[["cut",null,"US"]]]}</script>`;
  assert.throws(() => parseTrendingPagePayload(truncatedParen), /truncated or malformed/u);
});
