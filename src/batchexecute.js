import {
  DEFAULTS,
  GOOGLE_TRENDING_BATCH_URL,
  TRENDING_NEWS_RPC_ID,
  TRENDING_NOW_RPC_ID,
  sortKeys
} from "./constants.js";
import { categoryId } from "./categories.js";

export function buildTrendingNowRequest(options = {}) {
  const geo = options.geo ?? DEFAULTS.geo;
  const hl = options.hl ?? DEFAULTS.hl;
  const hours = Number(options.hours ?? DEFAULTS.hours);
  const category = categoryId(options.category ?? DEFAULTS.category);
  const sortKey = sortKeys[options.sort ?? DEFAULTS.sort] ?? sortKeys.relevance;
  const innerPayload = [null, null, geo, category, hl, hours, sortKey];
  const requestPayload = [[[
    TRENDING_NOW_RPC_ID,
    JSON.stringify(innerPayload, null, 0),
    null,
    "generic"
  ]]];

  const query = new URLSearchParams({
    rpcids: TRENDING_NOW_RPC_ID,
    "source-path": "/trending",
    hl
  });
  const body = new URLSearchParams({
    "f.req": JSON.stringify(requestPayload, null, 0)
  });

  return {
    url: `${GOOGLE_TRENDING_BATCH_URL}?${query}`,
    body
  };
}

/**
 * Build a w4opAf request resolving news-article references (`news_refs` from
 * trending rows) into article details.
 *
 * @param {Array<{ id: number, lang?: string, geo?: string } | [number, string, string]>} refs
 * @param {{ hl?: string, geo?: string }} [options]
 */
export function buildTrendingNewsRequest(refs, options = {}) {
  const hl = options.hl ?? DEFAULTS.hl;
  const triples = refs.map((ref) => (Array.isArray(ref)
    ? [Number(ref[0]), String(ref[1] ?? "en"), String(ref[2] ?? options.geo ?? DEFAULTS.geo)]
    : [Number(ref.id), String(ref.lang ?? "en"), String(ref.geo ?? options.geo ?? DEFAULTS.geo)]));
  // Trailing `3` mirrors the Trending Now UI request; semantics undocumented.
  const innerPayload = [triples, 3];
  const requestPayload = [[[
    TRENDING_NEWS_RPC_ID,
    JSON.stringify(innerPayload, null, 0),
    null,
    "generic"
  ]]];

  const query = new URLSearchParams({
    rpcids: TRENDING_NEWS_RPC_ID,
    "source-path": "/trending",
    hl
  });
  const body = new URLSearchParams({
    "f.req": JSON.stringify(requestPayload, null, 0)
  });

  return {
    url: `${GOOGLE_TRENDING_BATCH_URL}?${query}`,
    body
  };
}

/**
 * Extract article rows from a parsed w4opAf payload. Each raw article is
 * `[title, url, source, [timestamp], thumbnail_url]`.
 */
export function newsArticlesFromPayload(payload) {
  const list = Array.isArray(payload) && Array.isArray(payload[0]) ? payload[0] : [];
  return list.filter((article) => Array.isArray(article) && typeof article[0] === "string");
}

function stripXssiPrefix(text) {
  const trimmed = String(text ?? "").trim();
  return trimmed.startsWith(")]}'") ? trimmed.slice(4) : trimmed;
}

/**
 * Extract every top-level JSON array from a string, tolerating the numeric
 * length-prefix lines that Google's batchexecute endpoint interleaves between
 * streamed chunks. String contents (including bracket characters and escapes)
 * are skipped so they never affect bracket depth.
 *
 * @param {string} text
 * @returns {string[]}
 */
function extractJsonArrayAt(text, start) {
  if (start < 0 || text[start] !== "[") {
    return null;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      continue;
    }
    if (char === "\"") {
      inString = true;
    } else if (char === "[") {
      depth += 1;
    } else if (char === "]") {
      depth -= 1;
      if (depth === 0) {
        return { raw: text.slice(start, index + 1), end: index + 1 };
      }
    }
  }
  return null;
}

function extractJsonArrays(text) {
  const arrays = [];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "[") {
      continue;
    }
    const found = extractJsonArrayAt(text, index);
    if (!found) {
      break;
    }
    arrays.push(found.raw);
    index = found.end - 1;
  }
  return arrays;
}

export function parseBatchexecuteResponse(text, rpcId = TRENDING_NOW_RPC_ID) {
  const body = stripXssiPrefix(text);
  const chunks = extractJsonArrays(body);
  if (chunks.length === 0) {
    throw new Error("Google Trends batchexecute response did not contain JSON");
  }

  for (const chunk of chunks) {
    let payload;
    try {
      payload = JSON.parse(chunk);
    } catch {
      continue;
    }
    if (!Array.isArray(payload)) {
      continue;
    }
    const entry = payload.find((candidate) => (
      Array.isArray(candidate) &&
      candidate.length >= 3 &&
      candidate[0] === "wrb.fr" &&
      candidate[1] === rpcId
    ));
    if (entry) {
      if (typeof entry[2] !== "string" || entry[2].trim() === "") {
        const errorDetail = entry[5] !== undefined && entry[5] !== null
          ? ` (code ${JSON.stringify(entry[5])})`
          : "";
        throw new Error(`Google Trends batchexecute RPC ${rpcId} returned empty/error payload${errorDetail}`);
      }
      return JSON.parse(entry[2]);
    }
  }

  throw new Error(`Google Trends batchexecute response did not include ${rpcId}`);
}

/**
 * Extract the inline SSR `AF_initDataCallback({key: 'ds:0', ..., data: [...]})`
 * payload from the Google Trends `/trending` HTML page.
 *
 * @param {string} html
 * @returns {unknown}
 */
function findMatchingObjectEnd(source, openBraceIndex, limit) {
  let depth = 0;
  let inQuote = null;
  let escaped = false;
  for (let i = openBraceIndex; i < limit; i += 1) {
    const ch = source[i];
    if (inQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      inQuote = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return limit;
}

export function parseTrendingPagePayload(html) {
  const source = String(html ?? "");
  const keyPattern = /AF_initDataCallback\s*\(\s*\{\s*key\s*:\s*(['"])ds:0\1/gu;
  const match = keyPattern.exec(source);
  if (!match) {
    throw new Error("Google Trends trending page did not contain ds:0 payload");
  }
  const openBrace = source.indexOf("{", match.index);
  const afterKey = match.index + match[0].length;
  const scriptEnd = source.indexOf("</script>", afterKey);
  const scriptLimit = scriptEnd >= 0 ? scriptEnd : source.length;
  const blockEnd = findMatchingObjectEnd(source, openBrace, scriptLimit);
  const dataPattern = /\bdata\s*:\s*\[/gu;
  dataPattern.lastIndex = afterKey;
  const dataMatch = dataPattern.exec(source);
  if (!dataMatch || dataMatch.index >= blockEnd) {
    throw new Error("Google Trends ds:0 callback did not contain data array");
  }
  const arrayStart = dataMatch.index + dataMatch[0].length - 1;
  const extracted = extractJsonArrayAt(source, arrayStart);
  if (!extracted || extracted.end > blockEnd) {
    throw new Error("Google Trends ds:0 data array was truncated or malformed");
  }
  return JSON.parse(extracted.raw);
}

export function trendingRowsFromPayload(payload) {
  if (Array.isArray(payload) && Array.isArray(payload[1])) {
    return payload[1].filter((row) => Array.isArray(row) && typeof row[0] === "string" && row[0].trim() !== "");
  }
  return [];
}
