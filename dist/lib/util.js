"use strict";
// Small helpers shared by the server files. No runtime globals: everything is passed in.

const lower = (v) => String(v || "").toLowerCase();
const messageOf = (e) => (e && (e.message || e.code)) || String(e);

// A client payload as a plain object. Anything too big, or not an object, is refused (null).
function parsePayload(raw, maxLength = 1024) {
  let value = raw;
  try {
    if (typeof value === "string") {
      if (value.length > maxLength) return null;
      value = JSON.parse(value || "{}");
    } else if (value && JSON.stringify(value).length > maxLength) return null;
  } catch (_) { return null; }
  if (value === undefined || value === null) return {};
  return typeof value === "object" && !Array.isArray(value) ? value : null;
}

// A whole number in [min, max], or null. Strings, fractions, NaN and Infinity are refused.
const intIn = (v, min, max) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);
// The same, for configuration values: falls back to a default and clamps.
const clampInt = (v, min, max, fallback) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const text = (v, max = 160) => (typeof v === "string" ? v.slice(0, max) : "");

// Runs jobs one at a time per key. A job holding several keys waits for all of them: the keys are
// taken together, in one synchronous step, so two jobs can never wait for each other.
function createLocks() {
  const tails = new Map();
  return function lock(keys, work) {
    const list = [...new Set(keys)];
    const before = Promise.all(list.map((k) => tails.get(k)));
    const result = before.then(work);
    const tail = result.then(() => {}, () => {});
    for (const k of list) tails.set(k, tail);
    tail.then(() => { for (const k of list) if (tails.get(k) === tail) tails.delete(k); });
    return result;
  };
}

function createLimiter({ limit, windowMs, now }) {
  const seen = new Map();
  return {
    allow(key) {
      const t = now();
      let b = seen.get(key);
      if (!b || t - b.start >= windowMs) { b = { start: t, used: 0 }; seen.set(key, b); }
      return ++b.used <= limit;
    },
    forget(key) { seen.delete(key); },
  };
}

// JSON files written through a temporary file, so a crash cannot leave a half-written one.
function createFiles({ fs, path, logger }) {
  function read(file) {
    let raw;
    try { raw = fs.readFileSync(file, "utf8"); } catch (error) { if (error && error.code === "ENOENT") return null; throw error; }
    try { return JSON.parse(raw); } catch (error) {
      const aside = `${file}.corrupt-${Date.now()}`;
      fs.renameSync(file, aside);
      logger.error(`${file} is not valid JSON: kept as ${aside}`);
      return null;
    }
  }
  function write(file, value, pretty) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, pretty ? 2 : 0)}\n`);
    fs.renameSync(`${file}.tmp`, file);
  }
  return { read, write };
}

module.exports = { lower, messageOf, parsePayload, intIn, clampInt, text, createLocks, createLimiter, createFiles };
