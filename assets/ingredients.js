// Measurement-aware ingredient handling, shared by the Double Batch toggle
// and user ingredient rules. Parses leading quantities in many shapes —
// unicode vulgar fractions (2 ¼), ASCII fractions (1 1/2, 1-1/2, 3/4),
// decimals, ranges (2-3, 2 to 4) and plain integers — scales them as exact
// fractions, and adjusts countable unit words ("1 can" -> "2 cans").
// Also: ingredient-name extraction for the preferences autocomplete,
// rule matching, and scrubbing excluded ingredients out of Method text.

const VULGAR = {
  "½": [1, 2], "⅓": [1, 3], "⅔": [2, 3], "¼": [1, 4], "¾": [3, 4],
  "⅕": [1, 5], "⅖": [2, 5], "⅗": [3, 5], "⅘": [4, 5],
  "⅙": [1, 6], "⅚": [5, 6], "⅛": [1, 8], "⅜": [3, 8], "⅝": [5, 8], "⅞": [7, 8],
};
const VULGAR_CHARS = Object.keys(VULGAR).join("");
const GLYPH = new Map(Object.entries(VULGAR).map(([ch, [n, d]]) => [`${n}/${d}`, ch]));

const UNITS = [
  "cup", "tablespoon", "teaspoon", "tbsp", "tbs", "tbl", "tsp", "oz", "ounce",
  "pound", "lb", "gram", "kg", "ml", "liter", "litre", "quart", "pint",
  "gallon", "clove", "can", "jar", "package", "packet", "pkg", "box", "pinch",
  "dash", "handful", "sprig", "stalk", "stick", "slice", "piece", "head",
  "bunch", "egg", "potato", "tomato", "onion", "steak", "breast", "fillet",
  "loaf", "bag", "ear", "pat", "square",
];
const UNIT_SING = new Set(UNITS);
const UNIT_PLURAL = new Set(UNITS.map((u) => pluralWord(u)));
const ABBREV = new Set(["tbsp", "tbs", "tbl", "tsp", "oz", "lb", "kg", "ml"]);

function gcd(a, b) { return b ? gcd(b, a % b) : a; }
function frac(n, d) {
  if (d < 0) { n = -n; d = -d; }
  const g = gcd(Math.abs(n), d) || 1;
  return { n: n / g, d: d / g };
}
function addFrac(whole, [n, d]) { return frac(whole * d + n, d); }
function toFrac(x) { return frac(Math.round(x * 1000), 1000); }

function pluralWord(w) {
  if (/(ch|sh|ss|x|z|s)$/i.test(w)) return w + "es";
  if (/[^aeiou]y$/i.test(w)) return w.slice(0, -1) + "ies";
  return w + "s";
}
function singularWord(w) {
  if (/es$/i.test(w) && /(ch|sh|ss|x|z|s)es$/i.test(w)) return w.slice(0, -2);
  if (/ves$/i.test(w)) return w.slice(0, -3) + "f";
  if (/s$/i.test(w) && !/ss$/i.test(w) && w.length > 3) return w.slice(0, -1);
  return w;
}

// Render an exact fraction the way recipes write it: "29", "½", "1 ½", "7/3".
function fmtFraction(v) {
  let whole = 0, f = v;
  if (Math.abs(v.n) > v.d) {
    whole = Math.trunc(v.n / v.d);
    f = frac(v.n % v.d, v.d);
  }
  const glyph = f.d > 1 ? GLYPH.get(`${Math.abs(f.n)}/${f.d}`) : null;
  const part = glyph ?? (f.d === 1 ? String(Math.abs(f.n)) : `${Math.abs(f.n)}/${f.d}`);
  if (!whole) return (f.n < 0 ? "-" : "") + part;
  return `${whole}${f.n ? " " + part : ""}`;
}

/* ------------------------------------------------------------- quantities */

const RX_VULGAR = new RegExp(`([${VULGAR_CHARS}])`);

// Parse one quantity token at position p of s: { end, values:[{n,d}..], sep }.
function parseAt(s, p) {
  const rest = s.slice(p);
  let m;
  if ((m = new RegExp(`^(\\d+)\\s*([${VULGAR_CHARS}])`).exec(rest)))
    return { end: p + m[0].length, values: [addFrac(+m[1], VULGAR[m[2]])] };
  if ((m = /^(\d+)\s+(\d+)\s*\/\s*(\d+)/.exec(rest)))
    return { end: p + m[0].length, values: [addFrac(+m[1], [+m[2], +m[3]])] };
  if ((m = /^(\d+)\s*[-–]\s*(\d+)\s*\/\s*(\d+)/.exec(rest)))
    return { end: p + m[0].length, values: [addFrac(+m[1], [+m[2], +m[3]])] };
  if ((m = new RegExp(`^([${VULGAR_CHARS}])`).exec(rest)))
    return { end: p + m[1].length, values: [frac(...VULGAR[m[1]])] };
  if ((m = /^(\d+)\s*\/\s*(\d+)/.exec(rest)))
    return { end: p + m[0].length, values: [frac(+m[1], +m[2])] };
  if ((m = /^(\d+)\.(\d+)/.exec(rest)))
    return { end: p + m[0].length, values: [frac(+(m[1] + m[2]), 10 ** m[2].length)] };
  if ((m = /^(\d+)(\s*[-–]\s*|\s+to\s+|\s+or\s+)(\d+)/.exec(rest))) {
    const a = +m[1], b = +m[3];
    if (b > a && b <= 99)
      return { end: p + m[0].length, values: [frac(a, 1), frac(b, 1)], sep: m[2] };
  }
  if ((m = /^(\d+)/.exec(rest)))
    return { end: p + m[0].length, values: [frac(+m[1], 1)] };
  return null;
}

// Leading quantity; falls back to the first quantity anywhere in the text
// ("Juice of 2 limes"). Returns { start, end, values, sep } or null.
function parseQuantity(text) {
  const first = text.search(/\S/);
  if (first < 0) return null;
  let r = parseAt(text, first);
  if (r) return { start: first, ...r };
  for (let i = 1; i < text.length; i++) {
    if (!/[\d½-⅞]/.test(text[i]) || !/[\s(,]/.test(text[i - 1])) continue;
    r = parseAt(text, i);
    if (r) return { start: i, ...r };
  }
  return null;
}

// Scale the quantity in text by factor. Returns the new text, or null when
// the line has no quantity ("salt and pepper to taste" stays as-is).
function scaleQuantityText(text, factor) {
  const q = parseQuantity(text);
  if (!q) return null;
  const f = toFrac(factor);
  const scaled = q.values.map((v) => frac(v.n * f.n, v.d * f.d));
  const repl = q.sep ? scaled.map(fmtFraction).join(q.sep) : fmtFraction(scaled[0]);

  const tail = q.start + repl.length;
  let out = text.slice(0, q.start) + repl + text.slice(q.end);

  // Countable unit after the quantity ("1 clove" -> "2 cloves", "1 large egg"
  // -> "2 large eggs"). Scan the consecutive words right after the quantity;
  // the first unit word governs. Abbreviations stay invariant ("2 oz").
  const suffix = out.slice(tail);
  const cands = [];
  for (let pos = 0; cands.length < 4;) {
    const m = /^\s*([A-Za-z]+)/.exec(suffix.slice(pos));
    if (!m) break;
    const at = pos + m[0].indexOf(m[1]);
    cands.push({ w: m[1], at });
    pos = at + m[1].length;
  }
  const sv = scaled[0];
  const newV = sv.n / sv.d;
  for (const { w, at } of cands) {
    const u = w.toLowerCase();
    if (!UNIT_SING.has(u) && !UNIT_PLURAL.has(u)) continue;
    let next = null;
    if (!ABBREV.has(u)) {
      if (newV > 1 && UNIT_SING.has(u) && !UNIT_PLURAL.has(u)) next = pluralWord(w);
      else if (newV === 1 && UNIT_PLURAL.has(u)) next = singularWord(w);
    }
    if (next && next !== w) {
      if (w[0] === w[0].toUpperCase() && next[0] !== next[0].toUpperCase())
        next = next[0].toUpperCase() + next.slice(1);
      out = out.slice(0, tail + at) + next + out.slice(tail + at + w.length);
    }
    break;
  }
  return out;
}

/* ------------------------------------------------------- name extraction */

// Strip the quantity, unit and trailing asides from an ingredient line to
// get a canonical-ish name for the preferences vocabulary.
function extractIngredientName(line) {
  let rest = line;
  const q = parseQuantity(line);
  if (q && q.start <= 1) {
    rest = line.slice(q.end);
    const mw = /^\s*([A-Za-z]+)(?:\s+of\b)?/.exec(rest);
    if (mw && (UNIT_SING.has(mw[1].toLowerCase()) || UNIT_PLURAL.has(mw[1].toLowerCase())))
      rest = rest.slice(mw[0].length);
  }
  rest = rest.replace(/^[\s,;(.]+/, "");
  let name = rest.split(/\s*(?:[,;(]|\s+(?:to\s+taste|adjust|such as|about|divided|optional|plus|for|minced|diced|chopped|shredded|crushed|finely|coarsely|freshly|thinly|roughly|or)\b)/i)[0];
  name = name.replace(/\s+/g, " ").trim().replace(/[-–/]+$/, "").trim();
  const words = name.split(" ");
  if (words.length > 4) name = words.slice(0, 4).join(" ");
  if (!name || /^\d/.test(name) || new RegExp(`^[${VULGAR_CHARS}\s]*$`).test(name)) return null;
  return name;
}

// Collect ingredient names from one recipe's markdown into vocab
// (Map lowerName -> { name, recipes }). Counts unique names per file.
function indexIngredientNames(md, vocab) {
  let inIngredients = false;
  const seen = new Set();
  for (const line of md.split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      if (h[1].length === 2) inIngredients = /^ingredients\s*:?$/i.test(h[2].trim());
      continue;
    }
    if (!inIngredients) continue;
    const b = /^[-*+]\s+(.+)$/.exec(line);
    if (!b) continue;
    const name = extractIngredientName(b[1]);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    let e = vocab.get(key);
    if (!e) vocab.set(key, (e = { name, recipes: 0 }));
    e.recipes++;
  }
}

/* -------------------------------------------------------------- rules */

function reEscape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// "Sriracha" also matches "Srirachas"; "large eggs" also matches
// "1 large egg". A trailing s on the name is made optional instead.
function namePattern(n) {
  const e = reEscape(n);
  return /s$/i.test(n) ? `${e.slice(0, -1)}s?` : `${e}(?:es|s)?`;
}

// A rule named "Sriracha" matches "2 teaspoons Sriracha sauce", tolerating
// simple plural forms on either side.
function ruleFor(rules, text) {
  for (const r of rules) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${namePattern(r.name)}(?![\\p{L}])`, "iu");
    if (re.test(text)) return r;
  }
  return null;
}

/* -------------------------------------------------- method scrubbing */

const wordCount = (s) => (s.match(/[\p{L}\p{N}]+/gu) || []).length;

// Remove mentions of excluded ingredients from one Method sentence.
function scrubSentence(sent, names) {
  let t = sent;
  for (const n of names) {
    const N = namePattern(n);
    t = t.replace(new RegExp(`\\s*(?:,|&|\\band\\b|\\bor\\b)\\s+(?:the\\s+|some\\s+|a\\s+|an\\s+)?${N}\\b`, "giu"), "");
    t = t.replace(new RegExp(`\\b(?:the\\s+|some\\s+|a\\s+|an\\s+)?${N}\\b[\\s,]*(?:(?:and|or)\\s+|&\\s*)?`, "giu"), "");
  }
  return t
    .replace(/\s+(?:and|or)(?=\s+(?:and|or)\b)/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/,{2,}/g, ",")
    .replace(/([.!?])[,.]+/g, "$1")
    .replace(/([.!?])(?=[\p{L}])/gu, "$1 ")
    .trim();
}

// Scrub a whole Method item. Sentences unaffected by the exclusion are kept
// as-is; scrubbed sentences that degrade below 3 words are dropped.
// Returns { text, empty }.
function scrubMethodText(text, names) {
  const kept = [];
  for (const sent of text.split(/(?<=[.!?])\s+/)) {
    const after = scrubSentence(sent, names);
    if (after === sent || wordCount(after) >= 3) kept.push(after);
  }
  const out = kept.join(" ").replace(/^[\s,;]+/, "").trim();
  return { text: out, empty: wordCount(out) < 2 };
}

export {
  parseQuantity,
  scaleQuantityText,
  extractIngredientName,
  indexIngredientNames,
  ruleFor,
  scrubMethodText,
};
