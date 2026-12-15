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
function toFrac(x) {
  // Smallest denominator that reproduces x — so 1.6̅6 renders "1 ⅔", not "1 667/1000".
  for (let d = 1; d <= 1000; d++) {
    const n = Math.round(x * d);
    if (Math.abs(x - n / d) < 1e-6) return frac(n, d);
  }
  return frac(Math.round(x * 1000), 1000);
}

function pluralWord(w) {
  if (/(ch|sh|ss|x|z|s)$/i.test(w)) return w + "es";
  if (/[^aeiou]y$/i.test(w)) return w.slice(0, -1) + "ies";
  return w + "s";
}
function singularWord(w) {
  if (/es$/i.test(w) && /(ch|sh|ss|x|z|s)es$/i.test(w)) return w.slice(0, -2);
  if (/^cloves$/i.test(w)) return "clove"; // -ves plurals here end in -ve, not -f
  if (/ves$/i.test(w)) return w.slice(0, -3) + "f";
  if (/s$/i.test(w) && !/ss$/i.test(w) && w.length > 3) return w.slice(0, -1);
  return w;
}

// Render an exact fraction the way recipes write it: "29", "½", "1 ½", "7/3".
// Denominators recipes don't write (37/50 out of 0.87 × 2) fall back to a
// decimal — "1.74" reads better than "1 37/50" on a shopping list.
const COOK_DEN = new Set([2, 3, 4, 5, 6, 8, 16]);

function fmtFraction(v) {
  let whole = 0, f = v;
  if (Math.abs(v.n) > v.d) {
    whole = Math.trunc(v.n / v.d);
    f = frac(v.n % v.d, v.d);
  }
  if (f.d > 1 && !COOK_DEN.has(f.d)) return String(Math.round((v.n / v.d) * 100) / 100);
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
// ("Juice of 2 limes"). With from > 0, finds the next quantity at or after
// that position. Returns { start, end, values, sep } or null.
function parseQuantity(text, from = 0) {
  const first = Math.max(from, text.search(/\S/));
  if (first < 0 || first >= text.length) return null;
  let r = parseAt(text, first);
  if (r) return { start: first, ...r };
  for (let i = first + 1; i < text.length; i++) {
    if (!/[\d½-⅞]/.test(text[i]) || !/[\s(,]/.test(text[i - 1])) continue;
    r = parseAt(text, i);
    if (r) return { start: i, ...r };
  }
  return null;
}

// Scale the quantity in text by factor. Returns the new text, or null when
// the line has no quantity ("salt and pepper to taste" stays as-is).
// With all=true every quantity outside parentheses is scaled ("2 tsp of
// salt and 1/2 tsp of black pepper", "1 Large or 2 Small apples") while
// pack sizes like "(14.5 oz)" stay untouched.
function scaleQuantityText(text, factor, all = false) {
  const qs = [];
  if (all) {
    const parens = [];
    for (const pm of text.matchAll(/\([^)]*\)/g)) parens.push([pm.index, pm.index + pm[0].length]);
    let pos = 0;
    while (qs.length < 6) {
      const q = parseQuantity(text, pos);
      if (!q) break;
      if (!parens.some(([a, b]) => q.start >= a && q.start < b)) qs.push(q);
      pos = q.end;
    }
    if (!qs.length) return null;
    const f0 = toFrac(factor);
    // extras right-to-left so the head replacement keeps its offsets
    for (const e of qs.slice(1).reverse()) {
      const es = e.values.map((v) => frac(v.n * f0.n, v.d * f0.d));
      const er = e.sep ? es.map(fmtFraction).join(e.sep) : fmtFraction(es[0]);
      text = text.slice(0, e.start) + er + text.slice(e.end);
    }
  }
  const q = all ? qs[0] : parseQuantity(text);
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

// Where an ingredient name ends: punctuation or prep/asides.
const NAME_CUT = /\s*(?:[,;(]|\s+(?:to\s+taste|adjust|such as|about|divided|optional|plus|for|minced|diced|chopped|shredded|crushed|finely|coarsely|freshly|thinly|roughly|or)\b)/i;

// Text after quantity + unit are stripped, before name-cutting.
function ingredientCore(line) {
  let rest = line;
  const q = parseQuantity(line);
  if (q && q.start <= 1) {
    rest = line.slice(q.end);
    const mw = /^\s*([A-Za-z]+)(?:\s+of\b)?/.exec(rest);
    if (mw && (UNIT_SING.has(mw[1].toLowerCase()) || UNIT_PLURAL.has(mw[1].toLowerCase())) && rest.slice(mw[0].length).trim())
      rest = rest.slice(mw[0].length);
  }
  return rest.replace(/^[\s,;().]+/, "");
}

const wordCount = (s) => (s.match(/\S+/g) || []).length;

// Strip the quantity, unit and trailing asides from an ingredient line to
// get a canonical-ish name for the preferences vocabulary.
// cap limits vocabulary names; rule matching uses matchNameOf instead.
function extractIngredientName(line, cap = 4) {
  let name = ingredientCore(line).split(NAME_CUT)[0];
  name = name.replace(/\s+/g, " ").trim().replace(/[-–/]+$/, "").trim();
  if (cap) {
    const words = name.split(" ");
    if (words.length > cap) name = words.slice(0, cap).join(" ");
  }
  if (!name || /^\d/.test(name) || new RegExp(`^[${VULGAR_CHARS}\s]*$`).test(name)) return null;
  return name;
}

// Shared "½ teaspoon each salt and pepper" prefix: the unit between the
// quantity and the part names. Returns null when no shared prefix exists.
function eachPrefix(text) {
  const q = parseQuantity(text);
  if (!q || q.start > 1) return null;
  const m = /^\s*([A-Za-z]+(?:\s+[A-Za-z]+)*?)\s+each\b(?=[\s:,-]*\p{L})/iu.exec(text.slice(q.end));
  if (!m) return null;
  return { quantity: q.sep ? q.values.map(fmtFraction).join(q.sep) : fmtFraction(q.values[0]), unit: m[1] };
}

// Collect ingredient names from one recipe's markdown into vocab
// (Map key -> { name, recipes, aliases }). Compound bullets ("salt and
// pepper") index their parts separately; alias-group members index under
// the canonical name and are kept in `aliases` for search.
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
    const names = [];
    const c = compoundPartsRaw(name);
    if (c) for (const p of c.parts) {
      const pn = extractIngredientName(p);
      if (pn && !LEAD_STATE.has(normName(pn))) names.push(pn);
    }
    if (!names.length) names.push(name);
    for (const nm of names) {
      const canon = canonicalName(nm);
      const key = (canon || nm).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let e = vocab.get(key);
      if (!e) vocab.set(key, (e = { name: canon || nm, recipes: 0, aliases: new Set() }));
      e.recipes++;
      if (canon && normName(nm) !== canon) e.aliases.add(nm);
    }
  }
}

/* ----------------------------------------------------------- alias groups */

// Spellings the household treats as the same product, so one rule covers
// every variant. The first member is the canonical name shown in
// autocomplete. Deliberately SEPARATE products, never grouped: kosher /
// seasoned / garlic salt, garlic powder vs garlic, onion powder vs onion,
// green onions, cake/bread/self-rising flour vs all-purpose, buttermilk /
// condensed / evaporated / dry / skim / soy milk, light vs dark brown
// sugar stays grouped but cayenne / red-pepper flakes / bell pepper are
// not black pepper, peanut butter is not butter, smoked paprika is not
// paprika.
const ALIAS_GROUPS = [
  ["salt", "table salt"],
  ["black pepper", "pepper", "ground pepper", "ground black pepper",
    "freshly ground black pepper", "freshly ground pepper", "cracked pepper",
    "fresh cracked pepper"],
  ["sriracha", "sriracha sauce"],
  ["soy sauce", "low sodium soy sauce", "reduced sodium soy sauce"],
  ["sugar", "white sugar", "granulated sugar"],
  ["powdered sugar", "confectioners sugar", "confectioner sugar"],
  ["brown sugar", "packed brown sugar", "light brown sugar",
    "packed light brown sugar", "dark brown sugar"],
  ["all purpose flour", "flour", "white flour"],
  ["baking potato", "baked potato"],
  ["milk", "whole milk"],
  ["olive oil", "extra virgin olive oil"],
  ["butter", "unsalted butter"],
  ["parmesan cheese", "parmesan"],
  ["cheddar cheese", "cheddar", "sharp cheddar"],
  ["cream cheese", "creme cheese"],
  ["mayo", "mayonnaise"],
  ["cinnamon", "ground cinnamon"],
  ["paprika", "ground paprika"],
  ["garlic", "garlic clove", "cloves of garlic", "fresh garlic"],
  ["onion", "yellow onion", "sweet onion", "white onion"],
  ["bell pepper", "green bell pepper", "green pepper", "red bell pepper",
    "sweet pepper"],
  ["chicken broth", "low sodium chicken broth", "reduced sodium chicken broth",
    "chicken stock"],
  ["beef broth", "beef stock"],
  ["water", "boiling water", "warm water", "cold water", "ice water",
    "ice cold water"],
];

// State/size words that decorate a name without changing the ingredient
// ("packed brown sugar", "2 medium onions", "butter softened").
const LEAD_STATE = new Set([
  "packed", "lightly", "softened", "grated", "shredded", "chopped", "diced",
  "sliced", "minced", "rinsed", "drained", "thawed", "peeled", "large",
  "medium", "small", "med", "lg", "sm", "whole", "fresh", "each",
]);
const TAIL_STATE = new Set([
  "melted", "softened", "divided", "drained", "rinsed", "thawed", "chopped",
  "diced", "sliced", "minced", "grated", "shredded", "peeled", "packed",
]);

function normName(s) {
  return s.toLowerCase().replace(/[^a-z0-9\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function stripStates(n) {
  let w = n.replace(/^(?:of|each)\s+/g, "").split(" ");
  while (w.length > 1 && LEAD_STATE.has(w[0])) w = w.slice(1);
  while (w.length > 1 && TAIL_STATE.has(w[w.length - 1])) w = w.slice(0, -1);
  return w.join(" ");
}

const N_ALIAS = ALIAS_GROUPS.map((g) => g.map(normName));

/* ---------------------------------------------------------------- rules */

function reEscape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// "Sriracha" also matches "Srirachas"; "large eggs" also matches
// "1 large egg". A trailing s on the name is made optional instead.
// Spaces match the sloppy spacing of the scanned cards ("all purpose"
// for "all-purpose", "confectioners' sugar" for "confectioners sugar").
function namePattern(n) {
  const e = reEscape(n).replace(/ /g, "[\\s'-]*");
  return /s$/i.test(n) ? `${e.slice(0, -1)}s?` : `${e}(?:es|s)?`;
}

function wordEq(a, b) { return new RegExp(`^${namePattern(b)}$`, "iu").test(a); }

// The alias group a name belongs to (normalized members), or just the
// normalized name itself. Quantity/unit prefixes are tolerated, so
// "1/2 tsp of black pepper" groups as "black pepper".
function groupOf(name) {
  const bare = extractIngredientName(name) ?? name;
  const n = stripStates(normName(bare));
  for (const g of N_ALIAS) if (g.some((m) => wordEq(n, m))) return g;
  return [n];
}

const sameGroup = (a, b) => a.some((x) => b.some((y) => wordEq(x, y)));

// Canonical display name when a name belongs to an alias group ("" when
// it stands alone); used to merge autocomplete vocabulary.
function canonicalName(name) {
  const g = groupOf(name);
  return g.length > 1 ? g[0] : "";
}

// A leading cut/heat state the shopping name keeps ("shredded cheese",
// "diced onion"): shoppingName hoists it past the cut, so the display name
// must not let canonicalName fold it away ("minced garlic" stays "minced
// garlic", not "garlic").
const DISPLAY_STATE = /^(?:(?:finely|coarsely|thinly|roughly)\s+)?(?:melted|softened|chopped|diced|sliced|minced|grated|shredded|peeled|crushed|ground)\b\s+/i;

// Like canonicalName, but keeps a leading state modifier so aliased names
// stay distinct on the shopping list.
function canonicalDisplayName(name) {
  const m = DISPLAY_STATE.exec(name);
  if (!m) return canonicalName(name);
  const rest = name.slice(m[0].length);
  return m[0] + (canonicalName(rest) || rest);
}

/* ------------------------------------------------------- compound lines */

// One bullet naming several ingredients: "salt and pepper", "salt/pepper",
// "Salt, pepper and garlic to taste", "2 tsp of salt and 1/2 tsp of black
// pepper". Comma splits only happen when the line also uses and/&/slash,
// so plain prep tails ("1 cup sugar, packed") never split.
// Returns { parts, seps } with raw substrings, or null.
function compoundPartsRaw(name) {
  if (!/(?:\s+and\s+|\s*&\s*|(?<=\p{L})\/(?=\p{L}))/iu.test(name)) return null;
  const re = /(?:\s+and\s+|\s*&\s*|(?<=\p{L})\s*[/,]\s*(?=\p{L}))/giu;
  const parts = [];
  const seps = [];
  let prev = 0;
  let m;
  while ((m = re.exec(name))) {
    parts.push(name.slice(prev, m.index).trim());
    seps.push(m[0].trim());
    prev = m.index + m[0].length;
  }
  parts.push(name.slice(prev).trim());
  if (parts.length < 2 || parts.length > 4) return null;
  if (parts.some((p) => !/[\p{L}]/u.test(p) || p.split(/\s+/).length > 5)) return null;
  return { parts, seps };
}

// Name for rule matching. Like extractIngredientName but keeps more words
// and splices a trailing list piece back in: "Salt, pepper and garlic to
// taste" → "Salt, pepper and garlic", whose compound parts each get rules.
function matchNameOf(line) {
  const core = ingredientCore(line);
  const pieces = core.split(NAME_CUT);
  const clean = (s) => s.replace(/\s+/g, " ").trim().replace(/[-–/]+$/, "").trim();
  let name = clean(pieces[0]);
  if (name && pieces[1] && /\band\b|&|(?<=\p{L})\/(?=\p{L})/iu.test(pieces[1])) {
    const tail = clean(pieces[1]);
    if (tail && wordCount(tail) <= 6) name = `${name}, ${tail}`;
  }
  if (!name || /^\d/.test(name) || new RegExp(`^[${VULGAR_CHARS}\s]*$`).test(name)) return null;
  return name;
}

// Group(s) a line's ingredient name belongs to: the whole name plus, for
// compound lines, each part ("kosher salt and black pepper" →
// [["kosher salt"], [black-pepper group]]).
function lineGroups(text) {
  const name = matchNameOf(text);
  if (!name) return [];
  const gs = [groupOf(name)];
  const c = compoundPartsRaw(name);
  if (c) for (const p of c.parts) gs.push(groupOf(p));
  return gs;
}

// A rule applies when the line's ingredient (or any part of a compound
// line) belongs to the rule's alias group. Matching is head-noun based,
// not substring: a "salt" rule does NOT match "kosher salt" or "garlic
// salt", and a "bell pepper" rule does not match "black pepper".
function ruleFor(rules, text) {
  const gs = lineGroups(text);
  for (const r of rules) {
    const rg = groupOf(r.name);
    if (gs.some((g) => sameGroup(g, rg))) return r;
  }
  return null;
}

/* -------------------------------------------------- method scrubbing */

// Words that turn a short member into a DIFFERENT product; when one of
// these directly precedes a match, the mention stays ("kosher salt"
// survives a "salt" rule, "garlic powder" survives a "garlic" rule).
const COMPOUND_QUALS = new Set([
  "kosher", "sea", "garlic", "seasoned", "seasoning", "celery", "pickling",
  "onion", "smoked", "toasted", "green", "red", "cayenne", "bell", "chicken",
  "beef", "vegetable", "peanut", "sweetened", "evaporated", "skim",
  "buttermilk", "low", "reduced", "all", "cake", "bread", "self", "instant",
  "quick", "old", "confectioners", "confectioner", "powdered", "granulated",
  "brown", "cream", "lawry's", "lawrys",
]);

// Remove mentions of excluded ingredients from one Method sentence. Each
// excluded name scrubs its whole alias group, longest members first; bare
// single-word members are guarded so qualifiers keep the product intact.
function scrubSentence(sent, names) {
  let t = sent;
  for (const n of names) {
    const raw = normName(extractIngredientName(n) ?? n);
    const members = [...new Set([...groupOf(n), raw])].sort((a, b) => wordCount(b) - wordCount(a));
    for (const m of members) {
      const N = namePattern(m);
      const guarded = wordCount(m) === 1;
      const del = (mm, off, str) => {
        if (guarded) {
          const b = /(?:^|[^\p{L}'])([\p{L}']+)\s*$/iu.exec(str.slice(0, off));
          if (b && COMPOUND_QUALS.has(b[1].toLowerCase())) return mm;
        }
        return "";
      };
      t = t.replace(new RegExp(`\\s*(?:,|&|\\band\\b|\\bor\\b)\\s+(?:the\\s+|some\\s+|a\\s+|an\\s+)?${N}\\b`, "giu"), del);
      t = t.replace(new RegExp(`\\b(?:the\\s+|some\\s+|a\\s+|an\\s+)?${N}\\b[\\s,]*(?:(?:and|or)\\s+|&\\s*)?`, "giu"), del);
    }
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

/* ------------------------------------------------- shopping-list parsing */

// Unit spellings folded onto one spelling so amounts can be summed
// ("ounces"/"oz."/"ounce" → "oz", "cups" → "cup").
const UNIT_CANON = new Map([
  ["oz", "oz"], ["ounce", "oz"],
  ["g", "g"], ["gram", "g"],
  ["kg", "kg"],
  ["ml", "ml"],
  ["l", "l"], ["liter", "l"], ["litre", "l"],
  ["lb","lb"],["pound","lb"],["lbs","lb"],
  ["qt", "qt"], ["quart", "qt"],
  ["pt", "pt"], ["pint", "pt"],
  ["gal", "gal"], ["gallon", "gal"],
  ["cup", "cup"],
  ["tbsp", "tbsp"], ["tbs", "tbsp"], ["tbl", "tbsp"], ["tablespoon", "tbsp"],
  ["tsp", "tsp"], ["teaspoon", "tsp"],
  ["pinch", "pinch"], ["dash", "dash"], ["handful", "handful"],
  ["clove", "clove"], ["stick", "stick"], ["slice", "slice"], ["piece", "piece"],
  ["sprig", "sprig"], ["stalk", "stalk"], ["head", "head"], ["bunch", "bunch"],
  ["egg", "egg"], ["loaf", "loaf"], ["ear", "ear"], ["pat", "pat"], ["square", "square"],
]);

// Words for a retail package: "1 can", "2 jars", "3 boxes".
const PACK_WORDS = new Set([
  "can", "jar", "box", "bag", "package", "packet", "pkg", "bottle", "pouch",
  "tub", "tin", "bundle", "case",
]);

// Units with a real measurable size, i.e. worth suggesting packs for.
const MEASURE_UNITS = new Set(["oz", "lb", "g", "kg", "ml", "l", "qt", "pt", "gal", "cup", "tbsp", "tsp"]);

// Same-family unit pairs, so "2 lb" and "16 oz" of the same thing merge into
// one row instead of two. Only within a system: no oz↔g.
const DIM_OF = { oz: "oz", lb: "oz", g: "g", kg: "g", ml: "ml", l: "ml" };
const DIM_DIV = { lb: 16, kg: 1000, l: 1000 }; // lb→oz, kg→g, l→ml

// Canonical unit word; "" when the word is not a unit at all.
function normalizeUnit(w) {
  const u = String(w || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!u) return "";
  if (UNIT_CANON.has(u)) return UNIT_CANON.get(u);
  const sing = singularWord(u);
  if (UNIT_CANON.has(sing)) return UNIT_CANON.get(sing);
  if (PACK_WORDS.has(u)) return u;
  if (PACK_WORDS.has(sing)) return sing;
  if (UNIT_SING.has(u)) return u;
  if (UNIT_SING.has(sing)) return sing;
  return UNIT_PLURAL.has(u) ? sing : "";
}

// Convert n from one unit to another in the same family; null when the pair
// is not convertible.
function convertUnit(n, from, to) {
  if (from === to) return n;
  if (!DIM_OF[from] || DIM_OF[from] !== DIM_OF[to]) return null;
  const finer = DIM_DIV[from] ? to : from; // oz, g, ml are the fine sides
  const coarser = finer === from ? to : from;
  const k = DIM_DIV[coarser];
  if (!k) return null;
  return coarser === from ? n * k : n / k;
}

// Volume ladder for summing compound amounts across units ("1 cup plus
// 2 Tbsp"): convertUnit() gives up on cup↔tbsp, so sum via teaspoons.
const VOL_TSP = { tsp: 1, tbsp: 3, cup: 48 };

function sumAmounts(n1, u1, n2, u2) {
  if (u1 === u2) return n1 + n2;
  if (VOL_TSP[u1] && VOL_TSP[u2]) return n1 + (n2 * VOL_TSP[u2]) / VOL_TSP[u1];
  return convertUnit(n2, u2, u1);
}

// Sizes written next to a package unit: "2 (15-ounce) cans", "2 8oz cans",
// "(14.5 oz)", "1 - 14g can". Cups and friends are deliberately absent —
// "1 quart broth" is an amount, not a package.
const RX_PACK_SIZE =
  /(\d+(?:[.,]\d+)?|\d*\s*[½-⅞])\s*[-–]?\s*(oz|ounces?|grams?|g|kg|ml|liters?|litres?|l|pounds?|lbs?)\b/gi;

function packSizesOf(line) {
  const out = [];
  for (const m of String(line).matchAll(RX_PACK_SIZE)) {
    const q = parseAt(m[1], 0);
    const unit = normalizeUnit(m[2]);
    if (!q || !unit) continue;
    const n = Math.max(...q.values.map((v) => v.n / v.d));
    if (n > 0) out.push({ n, unit });
  }
  return out;
}

// "1 dozen eggs" multiplies the count; it is not a unit.
const MULT_WORDS = new Map([["dozen", 12]]);

// Only the curated unit words count as lead-in noise: normalizeUnit() also
// knows cooking words like "tomato", and that one belongs to a name.
function isUnitWord(w) {
  const lw = String(w).toLowerCase();
  if (PACK_WORDS.has(lw) || PACK_WORDS.has(singularWord(lw)) || MULT_WORDS.has(lw)) return true;
  const u = normalizeUnit(lw);
  return !!u && (UNIT_CANON.has(u) || UNIT_CANON.has(singularWord(lw)));
}

// A NAME_CUT tail that is nothing but a cut/heat state ("cheese, shredded",
// "onion, finely diced"): the shopping name keeps it as a leading modifier,
// so "shredded cheese" and "cheese" stay distinct. Prep asides (drained,
// rinsed, divided, packed, thawed) are not shopping attributes and stay out;
// a multi-state tail ("chopped and diced") never matches whole.
const CUT_STATE = /^(?:(?:finely|coarsely|thinly|roughly)\s+)?(?:melted|softened|chopped|diced|sliced|minced|grated|shredded|peeled|crushed|ground)\s*$/i;

// A remainder made only of prep states ("eggs, beaten", "onions, chopped and
// seeded"): the word before it is the ingredient, not a unit lead-in, so the
// unit-word loop must stop ("1 dozen eggs, beaten" is eggs, not beaten).
const STATE_TAIL = /^(?:(?:finely|coarsely|thinly|roughly|well)\s+)?(?:melted|softened|divided|drained|rinsed|thawed|beaten|chopped|diced|sliced|minced|grated|shredded|peeled|packed|crushed|ground|cracked|sifted|seeded|deveined|pitted|cored|quartered|cubed|halved|chilled|cold|warm|hot|large|medium|small|med|lg|sm|whole|fresh|dried)\s*$/i;

// The name for the shopping list: quantity, unit, pack size and pack word are
// all lead-in noise in front of it ("1 (16 oz) can tomato sauce (NOT PASTE)"
// → "tomato sauce"). ingredientCore() only strips cooking units, so pack
// notation has to come off here.
function shoppingName(line) {
  const q = parseQuantity(line);
  let s = (q && q.start <= 1 ? line.slice(q.end) : String(line)).replace(/^[\s,;.)\-–]+/, "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i++) {
    s = s.replace(/^(?:plus|\+)\s+/i, ""); // "– plus 1 Tbsp. Flour" after the unit came off
    let m =
      /^[([{][^)\]]*[)\]]\s*(?:each\b)?\s*/i.exec(s) || // "(16 oz)" "(15-ounce)" "(large)"
      /^[A-Za-z]+\(\s*s\s*\)\s*/i.exec(s) || // "cup(s)"
      /^\d+(?:[.,]\d+)?\s*[-–]?\s*[A-Za-z.]+\s*/i.exec(s); // "8oz" "15-ounce"
    if (!m) {
      const w = /^([A-Za-z.]+)\s*\)?\s*(?:of\s+)?/i.exec(s);
      if (w && isUnitWord(w[1])) m = w; // "cans" "oz." "dozen" "cups"
    }
    if (!m || !m[0].length) break;
    // keep "(" — the paren-size regex needs it to consume "(15 oz)" whole next pass
    const rest = s.slice(m[0].length).replace(/^[\s,;.)\-–]+/, "").trim();
    if (!rest) break; // the word was the ingredient itself ("3 eggs")
    if (STATE_TAIL.test(rest)) break; // noun + state tail ("dozen eggs, beaten")
    s = rest;
  }
  const cut = NAME_CUT.exec(s);
  const head = (cut ? s.slice(0, cut.index) : s).replace(/[\s,;.()-]+$/, "").trim();
  if (cut) {
    const tail = s.slice(cut.index).replace(/^[\s,;()]+/, "").replace(/\s+/g, " ").trim();
    s = head && CUT_STATE.test(tail) ? `${tail} ${head}` : head;
  } else {
    s = head;
  }
  if (!s || /^\d/.test(s) || wordCount(s) > 6) return "";
  return s;
}

// One ingredient bullet → what the shopping list needs from it:
// { raw, name, n, unit, kind, packs }. `n` is the amount (a range takes its
// upper bound, so you buy enough for the larger case); `unit` is canonical;
// `kind` is "measure" (oz/cup/…), "count" (cans of an unknown size) or
// "none" ("salt to taste"); `packs` are the package sizes the line names.
// A pack count ("2 (15-ounce) cans") is folded into its size so it merges
// with a "16 oz. can tomato sauce" line from another recipe.
function parseIngredientLine(line, cap = 3) {
  const raw = String(line).replace(/\s+/g, " ").trim();
  const packs = packSizesOf(raw);
  const name = shoppingName(raw) || extractIngredientName(raw, cap) || raw;
  const q = parseQuantity(raw);
  if (!q) return { raw, name, n: null, unit: "", kind: "none", packs };

  // First word after the amount that is a unit, a pack word or a multiplier.
  let unit = "";
  let unitEnd = q.end;
  let mult = 1;
  for (const w of raw.slice(q.end).matchAll(/[A-Za-z]+/g)) {
    const lw = w[0].toLowerCase();
    if (MULT_WORDS.has(lw)) {
      mult *= MULT_WORDS.get(lw);
      continue;
    }
    const u = normalizeUnit(w[0]);
    if (u) {
      unit = u;
      unitEnd = q.end + w.index + w[0].length;
      break;
    }
  }
  let n = Math.max(...q.values.map((v) => v.n / v.d)) * mult;
  const size = packs.find((p) => MEASURE_UNITS.has(p.unit));
  const out = (v, u, kind) => ({ raw, name, n: v, unit: u, kind, packs });

  // Compound amounts: "½ Cup – plus 1 Tbsp. Flour", "1 cup plus 2 Tbsp
  // butter". Only an explicit "plus"/"+" introduces the second amount — a
  // bare dash stays a range ("2-3 lbs"). The two amounts are summed into
  // the first unit; when the total is a sub-unit smidge of volume (< 1 tsp/
  // tbsp/cup) it isn't worth buying, so the row keeps just the product.
  if (unit && MEASURE_UNITS.has(unit)) {
    const rest = raw.slice(unitEnd);
    const pm = /^\s*[-–]?\s*(?:plus|\+)\s+/i.exec(rest);
    if (pm) {
      const q2 = parseQuantity(rest, pm.index + pm[0].length);
      if (q2) {
        const n2 = Math.max(...q2.values.map((v) => v.n / v.d));
        let unit2 = "";
        for (const w of rest.slice(q2.end).matchAll(/[A-Za-z]+/g)) {
          const u = normalizeUnit(w[0]);
          if (u) {
            unit2 = u;
            break;
          }
        }
        const total = unit2 ? sumAmounts(n, unit, n2, unit2) : null;
        if (total !== null) {
          if (VOL_TSP[unit] && total < 1)
            return { raw, name, n: null, unit: "", kind: "none", packs };
          n = total;
        }
      }
    }
  }

  // A package word means the amount is cans of something: multiply the count
  // by the size the line names ("2 (15-ounce) cans" → 30 oz).
  if (PACK_WORDS.has(unit))
    return size ? out(n * size.n, size.unit, "measure") : out(n, unit, n > 0 ? "count" : "none");
  // A real unit right after the amount may itself be the pack size
  // ("16 oz. can" is one 16 oz can; "2 8oz cans" is 16 oz).
  if (unit && MEASURE_UNITS.has(unit))
    return size && size.n !== n ? out(n * size.n, size.unit, "measure") : out(n, unit, "measure");
  if (unit) return out(n, unit, n > 0 ? "count" : "none");
  // No unit word at all but the line named a size: "beef chuck, 3 lb".
  if (size) return out(size.n, size.unit, "measure");
  return out(n, "", n > 0 ? "count" : "none");
}

export {
  parseQuantity,
  scaleQuantityText,
  extractIngredientName,
  indexIngredientNames,
  ruleFor,
  scrubMethodText,
  compoundPartsRaw,
  eachPrefix,
  canonicalName,
  canonicalDisplayName,
  groupOf,
  parseIngredientLine,
  packSizesOf,
  normalizeUnit,
  convertUnit,
  pluralWord,
  fmtFraction,
  toFrac,
  MEASURE_UNITS,
  PACK_WORDS,
};
