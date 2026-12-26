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

const REGEX_PREV_KEYWORDS = new Set([
  "return", "case", "throw", "in", "of", "typeof", "void", "delete",
  "new", "await", "yield", "else", "do"
]);
const REGEX_PREV_CHARS = new Set([
  "(", "[", "{", ":", ";", ",", "=", "!", "?", "&", "|", "^", "~",
  "+", "-", "*", "%", "<", ">"
]);

function canPrecedeRegex(prevToken) {
  return prevToken === "" || REGEX_PREV_CHARS.has(prevToken) || REGEX_PREV_KEYWORDS.has(prevToken);
}

function skipQuotedString(source, start, limit, quote) {
  let i = start + 1;
  while (i < limit) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i += 1;
  }
  return limit;
}

function skipRegexLiteral(source, start, limit) {
  let i = start + 1;
  let inClass = false;
  while (i < limit) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      return start + 1;
    }
    if (ch === "[") {
      inClass = true;
    } else if (ch === "]") {
      inClass = false;
    } else if (ch === "/" && !inClass) {
      i += 1;
      while (i < limit && /[a-z]/iu.test(source[i])) {
        i += 1;
      }
      return i;
    }
    i += 1;
  }
  return limit;
}

function skipWhitespaceAndComments(source, start, limit) {
  let i = start;
  while (i < limit) {
    const ch = source[i];
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < limit && source[i] !== "\n" && source[i] !== "\r") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      if (close < 0 || close + 2 > limit) {
        return limit;
      }
      i = close + 2;
      continue;
    }
    break;
  }
  return i;
}

function skipTemplateLiteral(source, start, limit) {
  let i = start + 1;
  while (i < limit) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      return i + 1;
    }
    if (ch === "$" && source[i + 1] === "{") {
      const next = skipBalancedBlock(source, i + 1, limit, "{", "}");
      if (next < 0) {
        return limit;
      }
      i = next;
      continue;
    }
    i += 1;
  }
  return limit;
}

function skipBalancedBlock(source, openIndex, limit, openChar, closeChar) {
  let depth = 0;
  let prevToken = "";
  let i = openIndex;
  while (i < limit) {
    const ch = source[i];
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) {
      i = skipWhitespaceAndComments(source, i, limit);
      continue;
    }
    if (ch === "\"" || ch === "'") {
      i = skipQuotedString(source, i, limit, ch);
      prevToken = "str";
      continue;
    }
    if (ch === "`") {
      i = skipTemplateLiteral(source, i, limit);
      prevToken = "str";
      continue;
    }
    if (ch === "/" && canPrecedeRegex(prevToken)) {
      i = skipRegexLiteral(source, i, limit);
      prevToken = "regex";
      continue;
    }
    if (ch === openChar) {
      depth += 1;
      prevToken = ch;
      i += 1;
      continue;
    }
    if (ch === closeChar) {
      depth -= 1;
      prevToken = ch;
      i += 1;
      if (depth === 0) {
        return i;
      }
      continue;
    }
    if (/[A-Za-z_$]/u.test(ch)) {
      let j = i + 1;
      while (j < limit && /[A-Za-z0-9_$]/u.test(source[j])) {
        j += 1;
      }
      prevToken = source.slice(i, j);
      i = j;
      continue;
    }
    prevToken = ch;
    i += 1;
  }
  return -1;
}

/**
 * Scan top-level property assignments inside a JS object literal (`{ ... }`),
 * skipping comments, strings, templates, regexes, and nested objects/arrays.
 * Returns a map of property name to the start index of its value expression.
 */
function topLevelObjectProps(source, openBraceIndex, endIndex) {
  const props = new Map();
  const limit = source[endIndex - 1] === "}" ? endIndex - 1 : endIndex;
  let i = openBraceIndex + 1;

  while (i < limit) {
    i = skipWhitespaceAndComments(source, i, limit);
    if (i >= limit) {
      break;
    }
    const ch = source[i];
    let key = null;
    if (ch === "\"" || ch === "'") {
      const endStr = skipQuotedString(source, i, limit, ch);
      if (endStr <= limit && source[endStr - 1] === ch) {
        key = source.slice(i + 1, endStr - 1);
      }
      i = endStr;
    } else if (/[A-Za-z_$]/u.test(ch)) {
      let j = i + 1;
      while (j < limit && /[A-Za-z0-9_$]/u.test(source[j])) {
        j += 1;
      }
      key = source.slice(i, j);
      i = j;
    }

    i = skipWhitespaceAndComments(source, i, limit);
    if (key !== null && source[i] === ":") {
      const valStart = skipWhitespaceAndComments(source, i + 1, limit);
      props.set(key, valStart);
      i = valStart;
    }

    // Advance to the next top-level comma, skipping nested blocks and literals.
    let prevToken = ":";
    while (i < limit) {
      const c = source[i];
      if (/\s/u.test(c)) {
        i += 1;
        continue;
      }
      if (c === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) {
        i = skipWhitespaceAndComments(source, i, limit);
        continue;
      }
      if (c === "\"" || c === "'") {
        i = skipQuotedString(source, i, limit, c);
        prevToken = "str";
        continue;
      }
      if (c === "`") {
        i = skipTemplateLiteral(source, i, limit);
        prevToken = "str";
        continue;
      }
      if (c === "/" && canPrecedeRegex(prevToken)) {
        i = skipRegexLiteral(source, i, limit);
        prevToken = "regex";
        continue;
      }
      if (c === "{" || c === "[" || c === "(") {
        const close = c === "{" ? "}" : (c === "[" ? "]" : ")");
        const next = skipBalancedBlock(source, i, limit, c, close);
        if (next < 0) {
          return props;
        }
        i = next;
        prevToken = close;
        continue;
      }
      if (c === ",") {
        i += 1;
        break;
      }
      if (/[A-Za-z_$]/u.test(c)) {
        let j = i + 1;
        while (j < limit && /[A-Za-z0-9_$]/u.test(source[j])) {
          j += 1;
        }
        prevToken = source.slice(i, j);
        i = j;
        continue;
      }
      prevToken = c;
      i += 1;
    }
  }
  return props;
}

function isDs0Key(source, keyStart, limit) {
  if (keyStart === undefined) {
    return false;
  }
  const slice = source.slice(keyStart, Math.min(limit, keyStart + 10));
  return /^(['"])ds:0\1/u.test(slice);
}

/**
 * Extract the inline SSR `AF_initDataCallback({key: 'ds:0', ..., data: [...]})`
 * payload from the Google Trends `/trending` HTML page. Scans `<script>` blocks
 * lexically so comments, strings, template literals, and regex literals cannot
 * spoof or prematurely close a callback.
 *
 * @param {string} html
 * @returns {unknown}
 */
export function parseTrendingPagePayload(html) {
  const source = String(html ?? "");
  const scripts = /<script\b/iu.test(source)
    ? [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/giu)].map((match) => match[1])
    : [source];

  let sawEmptyDs0 = false;
  let sawMalformedDs0 = false;

  for (const script of scripts) {
    const limit = script.length;
    let prevToken = "";
    let i = 0;

    while (i < limit) {
      const ch = script[i];
      if (/\s/u.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === "/" && (script[i + 1] === "/" || script[i + 1] === "*")) {
        i = skipWhitespaceAndComments(script, i, limit);
        continue;
      }
      if (ch === "\"" || ch === "'") {
        i = skipQuotedString(script, i, limit, ch);
        prevToken = "str";
        continue;
      }
      if (ch === "`") {
        i = skipTemplateLiteral(script, i, limit);
        prevToken = "str";
        continue;
      }
      if (ch === "/" && canPrecedeRegex(prevToken)) {
        i = skipRegexLiteral(script, i, limit);
        prevToken = "regex";
        continue;
      }
      if (/[A-Za-z_$]/u.test(ch)) {
        let j = i + 1;
        while (j < limit && /[A-Za-z0-9_$]/u.test(script[j])) {
          j += 1;
        }
        const ident = script.slice(i, j);
        i = j;
        prevToken = ident;
        if (ident !== "AF_initDataCallback") {
          continue;
        }

        const openParen = skipWhitespaceAndComments(script, i, limit);
        if (script[openParen] !== "(") {
          continue;
        }
        const openBrace = skipWhitespaceAndComments(script, openParen + 1, limit);
        if (script[openBrace] !== "{") {
          continue;
        }

        const objEnd = skipBalancedBlock(script, openBrace, limit, "{", "}");
        if (objEnd < 0) {
          const partialProps = topLevelObjectProps(script, openBrace, limit);
          if (isDs0Key(script, partialProps.get("key"), limit)) {
            sawMalformedDs0 = true;
          }
          break;
        }

        const afterBrace = skipWhitespaceAndComments(script, objEnd, limit);
        const hasCloseParen = script[afterBrace] === ")";
        const props = topLevelObjectProps(script, openBrace, objEnd);
        if (!isDs0Key(script, props.get("key"), objEnd)) {
          i = hasCloseParen ? afterBrace + 1 : objEnd;
          prevToken = hasCloseParen ? ")" : "}";
          continue;
        }

        if (!hasCloseParen) {
          sawMalformedDs0 = true;
          i = objEnd;
          prevToken = "}";
          continue;
        }

        const dataStart = props.get("data");
        if (dataStart === undefined || script[dataStart] !== "[") {
          sawEmptyDs0 = true;
          i = afterBrace + 1;
          prevToken = ")";
          continue;
        }

        const extracted = extractJsonArrayAt(script, dataStart);
        if (!extracted || extracted.end > objEnd) {
          sawMalformedDs0 = true;
          i = afterBrace + 1;
          prevToken = ")";
          continue;
        }

        return JSON.parse(extracted.raw);
      }

      prevToken = ch;
      i += 1;
    }
  }

  if (sawMalformedDs0) {
    throw new Error("Google Trends ds:0 data array was truncated or malformed");
  }
  if (sawEmptyDs0) {
    throw new Error("Google Trends ds:0 callback did not contain data array");
  }
  throw new Error("Google Trends trending page did not contain ds:0 payload");
}

export function trendingRowsFromPayload(payload) {
  if (Array.isArray(payload) && Array.isArray(payload[1])) {
    return payload[1].filter((row) => Array.isArray(row) && typeof row[0] === "string" && row[0].trim() !== "");
  }
  return [];
}
