// Shopping list: storage, cross-recipe aggregation, package suggestions and
// the plain-text / JSON-LD exports. Pure — no DOM. help.js drives storage,
// shopping-view.js renders, shopping-export.js hands off to stores.

import {
  groupOf,
  canonicalDisplayName,
  parseIngredientLine,
  convertUnit,
  pluralWord,
  fmtFraction,
  toFrac,
  MEASURE_UNITS,
  compoundPartsRaw,
  eachPrefix,
  parseQuantity,
} from "./ingredients.js";

export const LIST_KEY = "recipes-shopping";

/* ------------------------------------------------------------- storage */

// [{ path, batch }]: one entry per recipe, `batch` being its Batch Size
// multiplier (1 = the recipe as written). Kept in localStorage, not the
// prefs cookie — a dozen recipes' worth of list outgrows a 4 KB cookie.
export function normalizeList(raw) {
  const items = Array.isArray(raw && raw.items) ? raw.items : Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const it of items) {
    if (!it || typeof it.path !== "string") continue;
    const path = it.path.slice(0, 300);
    if (!path || seen.has(path) || path.includes("..")) continue;
    let batch = Number(it.batch);
    if (!Number.isFinite(batch) || batch <= 0 || batch > 100) batch = 1;
    seen.add(path);
    out.push({ path, batch });
  }
  return out;
}

export function loadList() {
  try {
    return normalizeList(JSON.parse(localStorage.getItem(LIST_KEY) || "null"));
  } catch {
    return [];
  }
}

export function saveList(items) {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify({ items }));
    return true;
  } catch {
    return false; // private mode / quota: the page still works in memory
  }
}

export function hasItem(items, path) {
  return items.some((it) => it.path === path);
}

// Newest entry first: it is the one you are about to shop for, and the
// shopping page lists entries in this order.
export function addItem(items, path) {
  if (hasItem(items, path)) return items;
  return [{ path, batch: 1 }, ...items];
}

export function removeItem(items, path) {
  return items.filter((it) => it.path !== path);
}

export const fmtBatch = (f) => fmtFraction(toFrac(f || 1));

/* --------------------------------------------------------- aggregation */

// Two spellings of one family collapse onto the finer unit so totals stay
// readable ("2 lb" + "16 oz" of the same thing → 48 oz, not two rows).
function finerUnit(a, b) {
  const ab = convertUnit(1, a, b);
  if (ab === null) return null;
  return ab >= 1 ? b : a;
}

// Identity comes from the alias groups the ingredient preferences already
// define: "pepper" merges with "black pepper", "salt" never absorbs
// "kosher salt".
function keyOf(name) {
  const g = groupOf(name);
  const key = g && g.length ? g[0] : String(name).trim().toLowerCase();
  return key || String(name).trim().toLowerCase();
}

// Split "salt and pepper" / "½ teaspoon each salt and pepper" into separate
// items so the merged list (and every export that reads it) shows one
// ingredient per line. Conservative: only when every part is a recognizable
// ingredient; asides ("divided", "optional"), "or" phrasings and ambiguous
// shared quantities pass through untouched. A trailing "to taste" is dropped
// before splitting, so "salt & pepper to taste" splits into salt and pepper.
// Lines the recipe page already split (.li-split) arrive as separate lines
// and pass through unchanged.
const SPLIT_ASIDE = /\b(?:divided|optional|reserved|plus|or)\b/iu;

// A whole comma-part that is only a prep/size state ("1 cup sugar, packed",
// "3 cups cheese, shredded", "eggs, large"): such parts describe the previous
// item, not a separate ingredient, so comma splitting must refuse them.
const SPLIT_STATE = /^(?:(?:finely|coarsely|thinly|roughly)\s+)?(?:melted|softened|divided|drained|rinsed|thawed|chopped|diced|sliced|minced|grated|shredded|peeled|packed|crushed|ground|cracked|sifted|beaten|seeded|deveined|pitted|cored|quartered|cubed|halved|chilled|cold|warm|hot|room\s+temperature|at\s+room\s+temperature|large|medium|small|med|lg|sm|whole|fresh|dried)$/iu;

// Comma-separated lists ("onions, celery, garlic") — the fallback when the
// line has no and/&/slash separator. Only clean lists of 2–5 recognizable
// ingredients qualify; anything with a state, aside or "or" passes through.
function splitCommaList(raw) {
  const parts = raw.split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 5) return null;
  for (const part of parts) {
    if (SPLIT_ASIDE.test(part) || SPLIT_STATE.test(part)) return null;
    if (!parseIngredientLine(part).name) return null;
  }
  return { parts };
}

function splitCompoundLine(line) {
  let raw = String(line).replace(/\s+/g, " ").trim();
  if (!raw || SPLIT_ASIDE.test(raw)) return null;
  raw = raw.replace(/\s*,?\s*\(?\s*to\s+taste\s*\)?\s*$/iu, "").trim();
  if (!raw) return null;
  const q = parseQuantity(raw);
  const ep = q && q.start <= 1 ? eachPrefix(raw) : null;
  // "½ teaspoon each salt and pepper": one shared quantity for every part.
  if (ep) {
    const rest = raw
      .slice(q.end)
      .replace(/^\s*[A-Za-z]+(?:\s+[A-Za-z]+)*?\s+each\b/iu, " ")
      .trim();
    const cp = compoundPartsRaw(rest);
    if (!cp) return null;
    const prefix = `${ep.quantity} ${ep.unit}`;
    const parts = [];
    for (const part of cp.parts) {
      if (SPLIT_STATE.test(part)) return null; // state-only part: refuse the split
      const parsed = parseIngredientLine(part);
      if (!parsed.name) return null;
      parts.push(parsed.n !== null ? part : `${prefix} ${part}`);
    }
    return parts;
  }
  // No shared "each": split only when every part stands on its own — the
  // line carries no quantity at all, or each part names its own. Split the
  // raw text so a leading quantity stays with the first part.
  const cp = compoundPartsRaw(raw) || splitCommaList(raw);
  if (!cp) return null;
  const parts = [];
  for (const part of cp.parts) {
    if (SPLIT_STATE.test(part)) return null; // state-only part: refuse the split
    const parsed = parseIngredientLine(part);
    if (!parsed.name) return null;
    if (q && parsed.n === null) return null; // shared quantity can't be split
    parts.push(part);
  }
  return parts;
}

function compoundSplitLines(lines) {
  const out = [];
  for (const line of lines) {
    const split = splitCompoundLine(line);
    if (split) out.push(...split);
    else out.push(line);
  }
  return out;
}

// Display categories for the merged list — the culinary terms shoppers use
// when they walk the store. Fresh = perishables needing refrigeration; Raw =
// produce that keeps at room temp; Spices = dried/crushed seasonings; Pantry
// = shelf-stable staples and packaged goods. `packLine` marks lines naming
// a package ("15 oz cans"), which are shelf goods whatever the ingredient
// itself is.
export const CATEGORIES = [
  { id: "fresh", label: "Fresh Ingredients" },
  { id: "raw", label: "Raw Ingredients" },
  { id: "spices", label: "Spices" },
  { id: "pantry", label: "Pantry" },
];

const CAT_CURED = /\b(?:bacon|ham|prosciutto|salami|pepperoni|sausage|deli|lunch\s*meat|hot\s*dogs?)\b/;
const CAT_RAW_MEAT = /\b(?:beef|pork|lamb|veal|chicken|turkey|duck|ground|steak|chops?|roasts?)\b/;
const CAT_FISH = /\b(?:fish|salmon|cod|halibut|tilapia|catfish|tuna|shrimp|scallops?|crab|lobster)\b/;
const CAT_PRODUCE = /\b(?:onions?|shallots?|scallions?|green\s*onions?|garlic|leeks?|bell\s*peppers?|green\s*peppers?|sweet\s*peppers?|pimentos?|celery|carrots?|broccoli|cauliflower|cucumbers?|zucchinis?|squash|tomatoes?|potatoes?|mushrooms?|corn|ginger|apples?|oranges?|lemons?|limes?|berries?|bananas?)\b/;
const CAT_LEAFY = /\b(?:lettuce|spinach|kale|chard|cabbage|sprouts?|greens)\b/;
const CAT_HERB = /\b(?:parsley|cilantro|basil|dill|mint|chives)\b/;
const CAT_DAIRY = /\b(?:milk|cream|cheese|butter|margarine|yogurt|sour\s*cream|ice\s*cream)\b|\beggs?\b(?!\s*noodle)/;
const CAT_SPICE = /\b(?:salt|seasoning|seasonings|spice|spices|bay\s*leaves?|cinnamon|nutmeg|cumin|paprika|chili\s*powder|chilli\s*powder|cayenne|turmeric|curry|cardamom|allspice|peppercorns?|mustard\s*seed|celery\s*seed|fennel\s*seed|star\s*anise|saffron|oregano|thyme|rosemary|sage|marjoram|coriander|sumac|five[\s-]?spice|old\s*bay|mrs\s*dash|onion\s*powder|garlic\s*powder|ground\s*ginger)\b|(?<!garlic\s)\bcloves?\b(?!\s+garlic\b)/;
const CAT_DRIED_FRUIT = /\b(?:raisins?|sultanas?|currants?|dried\s+(?:cranberries|apricots|cherries|fruit|peaches|dates?|figs?|mangoes?|pineapple))\b/;
const CAT_PACKAGED = /\b(?:canned|can\s+of|jarred|jar\s+of|bottled|pickled|boxed|packet|packets|powdered|instant)\b/;
const CAT_DRIED_STAPLE = /\b(?:beans?|lentils?|peas|split\s*peas|grains?|pasta|noodles?|rice|oats?)\b/;
const CAT_BROTH = /\b(?:broths?|stocks?|bouillons?)\b/;
// Lines naming an actual package ("15 oz cans", "2 packets") are shelf goods
// whatever the ingredient is; a plain weight ("1 pound sausage") is not.
const ROW_PACK = /\b(?:cans?|canned|tins?|jars?|bottles?|packets?|packages?|bags?|boxes?|cartons?|pkg)\b/i;

export function categoryOf(name, packLine = false) {
  const n = String(name || "").toLowerCase();
  if (!n) return "pantry";
  // dried beans/grains are shelf staples, not spices
  if (/\bdried\b/.test(n) && CAT_DRIED_STAPLE.test(n)) return "pantry";
  // dried herbs, dried fruit and ground aromatics → Spices
  if (/\bdried\b/.test(n) || CAT_SPICE.test(n) || CAT_DRIED_FRUIT.test(n)) return "spices";
  // bare "pepper" (and "black pepper", red pepper flakes) is the spice shelf
  if (/\bpeppers?\b/.test(n) && !/\b(?:bell|green|sweet|pimento|chili|chilli|jalape|pepperoncini|hot)\b/.test(n))
    return "spices";
  // broth/stock is a shelf liquid even when a size is named
  if (CAT_BROTH.test(n)) return "pantry";
  // package lines are shelf goods unless the item itself is perishable
  if (packLine && !/\bfrozen\b/.test(n)) return "pantry";
  if (CAT_PACKAGED.test(n)) return "pantry";
  // perishables → Fresh; produce → Raw; anything else → Pantry
  if (CAT_CURED.test(n) || /\bfrozen\b/.test(n) || CAT_FISH.test(n) || CAT_DAIRY.test(n) || CAT_RAW_MEAT.test(n) || CAT_HERB.test(n))
    return "fresh";
  if (CAT_LEAFY.test(n) || CAT_PRODUCE.test(n)) return "raw";
  return "pantry";
}

// `recipes`: [{ path, title, batch, lines }] where `lines` are the recipe's
// ingredient bullets already scaled by that recipe's batch size and the
// ingredient rules (shopping-view.js reads them out of the DOM after
// createIngredientSections().apply()).
export function aggregate(recipes, removed = null) {
  const rows = new Map();
  for (const r of recipes) {
    for (const line of compoundSplitLines(r.lines)) {
      const p = parseIngredientLine(line);
      if (!p.name) continue;
      const key = keyOf(p.name);
      if (key === "water") continue; // tap water is never a shopping item
      if (removed && removed.has(key)) continue;
      let row = rows.get(key);
      if (!row) {
        row = {
          key,
          name: canonicalDisplayName(p.name) || p.name,
          unit: "",
          qty: 0,
          counts: 0,
          hasMeasure: false,
          hasCount: false,
          freeText: false,
          cunit: "", // unit word for counted items ("can", "egg"): display only
          packLine: false, // the line named a package ("15 oz cans")
          packs: new Map(), // unit -> Set of package sizes the recipes name
          sources: [],
        };
        rows.set(key, row);
      }
      if (!row.sources.some((s) => s.path === r.path))
        row.sources.push({ path: r.path, title: r.title, batch: r.batch });

      if (ROW_PACK.test(line)) row.packLine = true;

      for (const pk of p.packs) {
        if (!MEASURE_UNITS.has(pk.unit) || !(pk.n > 0)) continue;
        if (!row.packs.has(pk.unit)) row.packs.set(pk.unit, new Set());
        row.packs.get(pk.unit).add(pk.n);
      }
      if (p.kind === "none" || p.n === null) {
        row.freeText = true;
        continue;
      }
      if (p.kind === "count" && !MEASURE_UNITS.has(p.unit)) {
        // counted, not measured ("2 cans" of an unnamed size, "3 eggs"): keep
        // this out of `unit` so a measured line can still set a real unit
        row.hasCount = true;
        row.counts += p.n;
        row.cunit = p.unit || row.cunit;
        continue;
      }
      // measure: fold onto the row's unit when the family matches
      if (row.unit && p.unit && row.unit !== p.unit) {
        const keep = finerUnit(row.unit, p.unit);
        if (!keep) {
          // different families (1 cup + 200 g): keep the measure you already
          // have and note the other as a plain amount
          row.mixed = (row.mixed || []).concat([{ n: p.n, unit: p.unit }]);
          continue;
        }
        if (keep !== row.unit) {
          const moved = convertUnit(row.qty, row.unit, keep);
          if (moved !== null) row.qty = moved;
          row.unit = keep;
        }
      }
      if (!row.unit && p.unit) row.unit = p.unit;
      row.qty += p.n;
      row.hasMeasure = true;
    }
  }

  const out = [];
  for (const row of rows.values()) {
    const unit = row.unit;
    const sizes = unit && row.packs.has(unit) ? [...row.packs.get(unit)] : [];
    const packs = row.hasMeasure ? suggestPacks(row.qty, unit, sizes) : null;
    out.push({
      key: row.key,
      name: row.name,
      unit,
      qty: row.qty || 0,
      counts: row.counts || 0,
      cunit: row.cunit,
      packLine: row.packLine,
      hasMeasure: row.hasMeasure,
      hasCount: row.hasCount,
      freeText: row.freeText,
      mixed: row.mixed || [],
      observed: sizes.length > 0,
      sizes: sizes.sort((a, b) => a - b),
      packs,
      needed: neededText(row),
      buy: packs ? packsText(packs) : null,
      cat: categoryOf(row.name, row.packLine),
      sources: row.sources,
    });
  }
  // By category, then alphabetical, with free-text reminders ("to taste")
  // kept out of the way.
  const catRank = (c) => {
    const i = CATEGORIES.findIndex((x) => x.id === c);
    return i < 0 ? CATEGORIES.length : i;
  };
  out.sort(
    (a, b) =>
      catRank(a.cat) - catRank(b.cat) ||
      (a.freeText ? 1 : 0) - (b.freeText ? 1 : 0) ||
      a.name.localeCompare(b.name),
  );
  return { recipes, rows: out };
}

// "24 oz" / "3" — what the recipes add up to; "" for free-text items
// ("frozen meatballs" has no amount to show a shopper).
function neededText(row) {
  if (row.hasMeasure) return fmtFraction(toFrac(row.qty)) + (row.unit ? ` ${row.unit}` : "");
  if (row.hasCount) {
    const u = row.cunit ? (row.counts > 1 ? pluralWord(row.cunit) : row.cunit) : "";
    return fmtFraction(toFrac(row.counts)) + (u ? ` ${u}` : "");
  }
  return "";
}

// Shelf guidance: one 16 oz can and one 8 oz can beat a single imaginary
// 32 oz can.
function packsText(p) {
  const bySize = new Map();
  for (const s of p.combo) bySize.set(s, (bySize.get(s) || 0) + 1);
  const parts = [...bySize.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([size, n]) => `${n} × ${fmtFraction(toFrac(size))} ${p.unit}`);
  return parts.join(" + ");
}

const DEFAULT_PACKS = {
  oz: [8, 16, 24, 28, 32],
  lb: [1, 2, 3, 5],
  g: [100, 250, 400, 500, 1000],
  kg: [1, 2, 5],
  ml: [250, 355, 500, 750, 1000],
  l: [1, 2],
};
const MAX_PACKS = 4;

// Choose the package combination that covers `total` with the least leftover,
// then the fewest packages, then no giant single pack. Sizes come from the
// recipes themselves when they name them ("2 (15-ounce) cans"), otherwise
// from ordinary shelf sizes for that unit.
export function suggestPacks(total, unit, sizes = []) {
  if (!(total > 0) || !MEASURE_UNITS.has(unit)) return null;
  const observed = [...new Set(sizes.filter((s) => Number.isFinite(s) && s > 0))].sort((a, b) => a - b);
  // Observed sizes first; defaults below the target join them so a lone
  // 8 oz observation can still split 24 oz as 16 + 8 instead of 3 × 8.
  const pool = (observed.length
    ? [...new Set([...observed, ...(DEFAULT_PACKS[unit] || []).filter((d) => d < total)])]
    : DEFAULT_PACKS[unit] || []
  ).sort((a, b) => a - b).slice(0, 6);
  if (!pool.length) return null;

  const cents = (x) => Math.round(x * 100); // 10.75 oz etc. stay exact
  const target = cents(total);
  const poolC = pool.map(cents);
  const largest = poolC[poolC.length - 1];
  let best = null;
  const accept = (sum, packs, combo) => {
    if (sum < target) return false;
    if (!best) return true;
    if (sum !== best.sum) return sum < best.sum;
    if (packs !== best.packs) return packs < best.packs;
    return combo.length && Math.max(...combo) < Math.max(...best.combo);
  };
  const rec = (i, sum, packs, combo) => {
    if (sum >= target + largest) return; // adding more only ever wastes more
    if (i === poolC.length) {
      if (accept(sum, packs, combo)) best = { sum, packs, combo };
      return;
    }
    for (let c = 0; packs + c <= MAX_PACKS; c++) {
      rec(i + 1, sum + c * poolC[i], packs + c, c ? combo.concat(Array(c).fill(poolC[i])) : combo);
    }
  };
  rec(0, 0, 0, []);
  if (!best) return null; // more than MAX_PACKS packages: buy the raw amount
  return {
    unit,
    total,
    combo: best.combo.map((c) => c / 100).sort((a, b) => b - a),
    sum: best.sum / 100,
    leftover: (best.sum - target) / 100,
    packs: best.packs,
    observed: observed.length > 0,
  };
}

/* ------------------------------------------------------------ exports */

// Plain text: recipes, then the merged list with what to buy.
export function toPlainText(model, meta = {}) {
  const L = [];
  L.push("Shopping list — Cameron Family Recipes");
  if (meta.date) L.push(meta.date);
  if (model.recipes.length) {
    L.push("", "Recipes:");
    for (const r of model.recipes)
      L.push(`  - ${r.title}${r.batch !== 1 ? ` (batch ${fmtBatch(r.batch)}x)` : ""}`);
  }
  L.push("", "List:");
  for (const row of model.rows) {
    let line = `  - ${row.name}${row.needed ? `: ${row.needed}` : ""}`;
    if (row.buy) line += `  (buy ${row.buy})`;
    if (row.mixed.length)
      line += `  + ${row.mixed.map((m) => `${fmtFraction(toFrac(m.n))} ${m.unit}`).join(", ")}`;
    if (row.sources.length)
      line += `  [${row.sources.map((s) => `${s.title}${s.batch !== 1 ? ` ${fmtBatch(s.batch)}x` : ""}`).join(", ")}]`;
    L.push(line);
  }
  L.push("", `${model.rows.length} item${model.rows.length === 1 ? "" : "s"} from ${model.recipes.length} recipe${model.recipes.length === 1 ? "" : "s"}`);
  return L.join("\n");
}

// schema.org ItemList: one ListItem per merged ingredient, with the amount as
// a QuantitativeValue and the recipes it comes from.
export function toJsonLd(model, meta = {}) {
  const host = meta.host || "";
  const items = model.rows.map((row, i) => {
    const product = { "@type": "Product", name: row.name };
    const item = {
      "@type": "ListItem",
      position: i + 1,
      name: row.name,
      description: row.needed + (row.buy ? ` (buy ${row.buy})` : ""),
      item: product,
    };
    if (row.hasMeasure || row.hasCount)
      item.hasProperty = [
        { "@type": "QuantitativeValue", unitText: row.unit || row.cunit || "", value: row.qty || row.counts },
      ];
    if (row.packs) {
      product.additionalProperty = [
        { "@type": "PropertyValue", name: "suggested packages", value: row.buy },
        { "@type": "PropertyValue", name: "package unit", value: row.unit },
      ];
    }
    if (row.sources.length) {
      item.isPartOf = {
        "@type": "ItemList",
        itemListElement: row.sources.map((s, j) => ({
          "@type": "ListItem",
          position: j + 1,
          name: s.title + (s.batch !== 1 ? ` (batch ${fmtBatch(s.batch)}x)` : ""),
          url: s.path && host ? `${host}/#/${s.path}` : undefined,
        })),
      };
    }
    return item;
  });
  const graph = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: "Shopping list — Cameron Family Recipes",
    itemListOrder: "https://schema.org/ItemListOrderAscending",
    numberOfItems: model.rows.length,
    itemListElement: items,
    associatedRecipe: model.recipes.map((r) => ({
      "@type": "Recipe",
      name: r.title,
      url: r.path && host ? `${host}/#/${r.path}` : undefined,
      recipeYield: r.batch !== 1 ? `${fmtBatch(r.batch)}×` : undefined,
    })),
  };
  if (meta.generated) graph.dateCreated = meta.generated;
  return graph;
}
