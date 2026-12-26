import {
  DEFAULTS,
  allowedFallbacks,
  allowedHours,
  allowedSorts,
  allowedStatuses
} from "./constants.js";
import { categoryId } from "./categories.js";

/**
 * Normalize and (optionally) validate fetch options shared by the CLI and the
 * public SDK entrypoints (`fetchTrendingNow`, `fetchTrendingRss`).
 *
 * Responsibilities that used to be duplicated across three call sites now live
 * here: applying defaults, coercing numeric fields, upper-casing `geo`,
 * resolving the `timeout_ms`/`fetch` aliases, and allowed-list validation. This
 * guarantees the SDK defaults and validates identically to the CLI.
 *
 * @param {Record<string, unknown>} raw
 * @param {{ validate?: boolean }} [config]
 * @returns {{
 *   geo: string, hours: number, category: string | number, status: string,
 *   sort: string, limit: number, hl: string, fallback: string,
 *   timeoutMs: number, retries: number, includeRaw: boolean, fetchImpl?: typeof fetch
 * }}
 */
function toFiniteNumber(value) {
  if (typeof value === "string" && value.trim() === "") {
    return Number.NaN;
  }
  return Number(value);
}

export function normalizeFetchOptions(raw = {}, { validate = true } = {}) {
  // `limit: "all"` (SDK) / `--limit all` (CLI) disables row-pool truncation.
  // Normalized to Infinity so filter.js can slice uniformly.
  const rawLimit = raw.limit ?? DEFAULTS.limit;
  const limit = typeof rawLimit === "string" && rawLimit.trim().toLowerCase() === "all"
    ? Infinity
    : toFiniteNumber(rawLimit);

  const options = {
    geo: String(raw.geo ?? DEFAULTS.geo).trim().toUpperCase(),
    hours: toFiniteNumber(raw.hours ?? DEFAULTS.hours),
    category: raw.category ?? DEFAULTS.category,
    status: raw.status ?? DEFAULTS.status,
    sort: raw.sort ?? DEFAULTS.sort,
    limit,
    hl: raw.hl ?? DEFAULTS.hl,
    fallback: raw.fallback ?? DEFAULTS.fallback,
    timeoutMs: toFiniteNumber(raw.timeoutMs ?? raw.timeout_ms ?? DEFAULTS.timeoutMs),
    // Extra retry attempts for transient HTTP failures; default 0 (off).
    retries: toFiniteNumber(raw.retries ?? DEFAULTS.retries),
    // Attach the pre-normalization Trending Now payload to the envelope.
    includeRaw: raw.includeRaw === true || raw.include_raw === true,
    fetchImpl: raw.fetchImpl ?? raw.fetch
  };

  if (validate) {
    if (!options.geo) {
      throw new Error("--geo must be a non-empty country/region code");
    }
    if (!allowedHours.includes(options.hours)) {
      throw new Error(`--hours must be one of: ${allowedHours.join(", ")}`);
    }
    if (!allowedStatuses.includes(options.status)) {
      throw new Error(`--status must be one of: ${allowedStatuses.join(", ")}`);
    }
    if (!allowedSorts.includes(options.sort)) {
      throw new Error(`--sort must be one of: ${allowedSorts.join(", ")}`);
    }
    if (!allowedFallbacks.includes(options.fallback)) {
      throw new Error(`--fallback must be one of: ${allowedFallbacks.join(", ")}`);
    }
    // Throws on an unknown non-numeric category; numeric ids pass for forward compat.
    categoryId(options.category);
    if (options.limit !== Infinity && (!Number.isInteger(options.limit) || options.limit < 0)) {
      throw new Error('--limit must be a non-negative integer or "all"');
    }
    if (!Number.isInteger(options.timeoutMs) || options.timeoutMs <= 0) {
      throw new Error("--timeout-ms must be a positive integer");
    }
    if (!Number.isInteger(options.retries) || options.retries < 0) {
      throw new Error("--retries must be a non-negative integer");
    }
  } else {
    // Non-validating callers still get safe values instead of NaN.
    if (options.limit !== Infinity && (!Number.isInteger(options.limit) || options.limit < 0)) {
      options.limit = DEFAULTS.limit;
    }
    if (!Number.isInteger(options.timeoutMs) || options.timeoutMs <= 0) {
      options.timeoutMs = DEFAULTS.timeoutMs;
    }
    if (!Number.isInteger(options.retries) || options.retries < 0) {
      options.retries = DEFAULTS.retries;
    }
  }

  return options;
}
