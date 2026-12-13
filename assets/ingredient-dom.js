// Ingredient-section DOM transforms, shared by recipe pages (help.js) and
// the shopping list (shopping-view.js), which re-renders recipe ingredients
// with their own batch multiplier. Everything is idempotent: each <li> keeps
// its original markup in data-orig, so a pass always restores before scaling.

import {
  ruleFor,
  scaleQuantityText,
  scrubMethodText,
  eachPrefix,
  parseQuantity,
} from "./ingredients.js";

// Following siblings of `heading` until the next same-or-higher heading. h3
// subsections (### Topping, …) belong to the enclosing section.
export function sectionSiblings(heading) {
  const out = [];
  let n = heading.nextElementSibling;
  while (n && n.tagName !== "H2") {
    out.push(n);
    n = n.nextElementSibling;
  }
  return out;
}

export const firstText = (el) =>
  el.firstChild && el.firstChild.nodeType === Node.TEXT_NODE ? el.firstChild : el;

const wordCount = (s) => (s.match(/\S+/g) || []).length;

// Split a raw ingredient line into per-ingredient segments when it names
// several things: "2 tsp of salt and 1/2 tsp of black pepper",
// "½ teaspoon each salt and pepper", "salt/pepper". Commas split only
// alongside and/&/slash so prep tails ("1 cup sugar, packed") survive.
function splitRawSegments(text) {
  if (!/(?:\s+and\s+|\s*&\s*|(?<=\p{L})\/(?=\p{L}))/iu.test(text)) return null;
  const re = /(?:\s+and\s+|\s*&\s*|(?<=\p{L})\s*[/,]\s*(?=\p{L}))/giu;
  const parts = [];
  const seps = [];
  let prev = 0;
  let m;
  while ((m = re.exec(text))) {
    if (/^\s*[/,]/.test(m[0]) && /^\s*(?:or|and|to|about)\b/iu.test(text.slice(m.index + m[0].length)))
      continue; // "pepper, or to taste": the comma leads a phrase, not an ingredient
    parts.push(text.slice(prev, m.index).trim());
    seps.push(m[0].replace(/\s+/g, " ").trim());
    prev = m.index + m[0].length;
  }
  parts.push(text.slice(prev).trim());
  if (parts.length < 2 || parts.length > 4) return null;
  if (parts.some((p) => !/[\p{L}]/u.test(p) || wordCount(p) > 5)) return null;
  return { parts, seps };
}

// Returns true when the line was handled as a compound bullet: excluded
// parts drop out (line hidden when all parts are), parts with different
// effective amounts scale in place or split into separate bullets.
function applyCompound(li, text, rules, batchFactor) {
  const raw = splitRawSegments(text);
  if (!raw) return false;
  const info = raw.parts.map((p) => ({ text: p, rule: ruleFor(rules, p) }));
  if (!info.some((i) => i.rule)) return false; // rules name none of the parts
  const shared = eachPrefix(text);

  // effective factor per part: rule factor × batch, but only where the
  // part (or the shared "each" prefix) actually carries a quantity
  const eff = info.map((i) => {
    if (!shared && !parseQuantity(i.text)) return 1;
    return (i.rule && !i.rule.exclude ? i.rule.factor : 1) * batchFactor;
  });
  const ownQty = info.map((i) => {
    const q = parseQuantity(i.text);
    if (!q) return false;
    if (shared) {
      const e = /\beach\b/i.exec(i.text);
      if (e && q.start < e.index) return false; // that quantity is the shared prefix
    }
    return true;
  });

  const kept = info.map((_, k) => k).filter((k) => !(info[k].rule && info[k].rule.exclude));
  if (!kept.length) {
    li.classList.add("li-excluded");
    return true;
  }
  const keptF = kept.map((k) => eff[k]);
  const joinKept = (texts) =>
    kept
      .reduce((acc, k, j) => (j === 0 ? texts[j] : acc + " " + (raw.seps[kept[j - 1]] || "and") + " " + texts[j]), "")
      .replace(/\s*\/\s*/g, "/")
      .replace(/\s+,/g, ",");

  if (keptF.every((f) => f === keptF[0])) {
    if (kept.length === info.length) {
      if (keptF[0] !== 1) {
        const out = scaleQuantityText(text, keptF[0], true);
        if (out !== null) li.textContent = out;
      }
      return true;
    }
    // an ingredient was excluded: rebuild the line from the surviving parts
    let rebuilt = joinKept(kept.map((k) => info[k].text));
    if (kept.length === 1 && shared) rebuilt = rebuilt.replace(/\s*\beach\b[:,\s]*/gi, " ");
    if (keptF[0] !== 1) {
      const out = scaleQuantityText(rebuilt, keptF[0], true);
      if (out !== null) rebuilt = out;
    }
    li.textContent = rebuilt.replace(/\s{2,}/g, " ").trim();
    return true;
  }

  if (kept.every((k) => ownQty[k])) {
    // every part brings its own measurement: scale each in place
    li.textContent = joinKept(
      kept.map((k, j) => scaleQuantityText(info[k].text, keptF[j], true) ?? info[k].text),
    );
    return true;
  }

  if (shared) {
    // "½ teaspoon each salt and pepper": separate bullets so each part
    // gets its own scaled share of the shared measurement
    const texts = kept.map((k, j) => {
      if (ownQty[k]) return scaleQuantityText(info[k].text, keptF[j], true) ?? info[k].text;
      const base = scaleQuantityText(`${shared.quantity} ${shared.unit}`, keptF[j]) ?? `${shared.quantity} ${shared.unit}`;
      const name = info[k].text.replace(/^[^,;]*?\beach\b[:,\s]*/i, "").trim() || info[k].text;
      return `${base} ${name}`;
    });
    li.textContent = texts[0];
    let prevEl = li;
    for (const t of texts.slice(1)) {
      const b = document.createElement("li");
      b.className = "li-split";
      b.textContent = t;
      prevEl.after(b);
      prevEl = b;
    }
    return true;
  }

  // parts mix measured and unmeasured without a shared prefix: scale the
  // whole line by the one factor that differs from 1
  const f = keptF.find((x) => x !== 1);
  if (f) {
    const out = scaleQuantityText(text, f, true);
    if (out !== null) li.textContent = out;
  }
  return true;
}

// One controller per rendered article. `getRules()` supplies the saved
// ingredient preferences; the controller owns the page batch multiplier so
// recipe pages and shopping-list cards each keep their own.
export function createIngredientSections(root, getRules = () => [], onBatch = null) {
  let batchFactor = 1; // page batch multiplier; 1 = off

  function applyToIngredients(h2) {
    ensureBatchControl(h2);
    const rules = getRules();
    for (const sec of sectionSiblings(h2)) {
      if (sec.tagName !== "UL" && sec.tagName !== "OL") continue;
      // split bullets are recreated from the originals on every pass
      for (const n of sec.querySelectorAll(":scope > li.li-split")) n.remove();
      for (const li of sec.querySelectorAll(":scope > li")) {
        // original markup is captured once; every pass restores before scaling
        if (!("orig" in li.dataset)) li.dataset.orig = li.innerHTML;
        li.innerHTML = li.dataset.orig;
        li.classList.remove("li-excluded");
        const text = (li.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        if (
          ![...li.childNodes].some((n) => n.nodeType === Node.ELEMENT_NODE) &&
          applyCompound(li, text, rules, batchFactor)
        )
          continue;
        const rule = ruleFor(rules, text);
        if (rule && rule.exclude) {
          li.classList.add("li-excluded");
          continue;
        }
        // rule factor composes with the batch multiplier: half rule × 2 batch = full
        const factor = (rule ? rule.factor : 1) * batchFactor;
        if (!(factor > 0) || factor === 1) continue;
        const out = scaleQuantityText(text, factor, true);
        if (out === null) continue; // "to taste" and friends: untouched
        if (![...li.childNodes].some((n) => n.nodeType === Node.ELEMENT_NODE)) {
          li.textContent = out;
        } else {
          // links/images inside the line are preserved; the amount lives in
          // the leading text run
          const head = (li.firstChild && li.firstChild.nodeType === Node.TEXT_NODE
            ? li.firstChild.textContent
            : text).trim();
          const headOut = scaleQuantityText(head, factor, true);
          if (headOut !== null && headOut !== head) firstText(li).textContent = headOut + " ";
        }
      }
    }
  }

  function scrubItem(it, exclusions) {
    if (!("origtext" in it.dataset)) it.dataset.origtext = it.textContent;
    it.textContent = it.dataset.origtext;
    it.classList.remove("li-excluded");
    if (!exclusions.length) return;
    const { text, empty } = scrubMethodText(it.textContent, exclusions);
    if (empty) {
      it.classList.add("li-excluded");
      return;
    }
    it.textContent = text;
  }

  function applyToMethod(h2) {
    const exclusions = getRules().filter((r) => r.exclude).map((r) => r.name);
    for (const sec of sectionSiblings(h2)) {
      if (sec.tagName === "P") {
        scrubItem(sec, exclusions);
      } else if (sec.tagName === "UL" || sec.tagName === "OL") {
        for (const it of sec.querySelectorAll("li")) scrubItem(it, exclusions);
      }
    }
  }

  function ensureBatchControl(h2) {
    let grp = h2.nextElementSibling;
    if (!grp || !grp.classList.contains("batch-group")) {
      grp = document.createElement("div");
      grp.className = "batch-group";
      grp.innerHTML =
        `<span class="batch-label">Batch Size:</span>` +
        `<button type="button" class="batch-btn" data-f="2" aria-pressed="false">2x</button>` +
        `<button type="button" class="batch-btn" data-f="3" aria-pressed="false">3x</button>` +
        `<label class="batch-custom-wrap">custom` +
        `<input class="batch-custom" type="number" min="0.25" max="100" step="0.25" placeholder="1" aria-label="Custom batch size"></label>`;
      for (const b of grp.querySelectorAll(".batch-btn")) {
        b.title = `Multiply every measurement on this page by ${b.dataset.f}`;
        b.addEventListener("click", () => {
          const f = Number(b.dataset.f);
          batchFactor = batchFactor === f ? 1 : f; // re-click turns it off
          apply();
          if (onBatch) onBatch(batchFactor);
        });
      }
      const inp = grp.querySelector(".batch-custom");
      inp.title = "Multiply every measurement by your own factor (Enter to apply)";
      const commit = () => {
        const v = parseFloat(inp.value);
        batchFactor = Number.isFinite(v) && v > 0 && v <= 100 ? v : 1;
        apply();
        if (onBatch) onBatch(batchFactor);
      };
      inp.addEventListener("change", commit);
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") commit(); });
      h2.after(grp);
    }
    const customActive = batchFactor !== 1 && batchFactor !== 2 && batchFactor !== 3;
    for (const b of grp.querySelectorAll(".batch-btn"))
      b.setAttribute("aria-pressed", String(batchFactor === Number(b.dataset.f)));
    const inp = grp.querySelector(".batch-custom");
    if (document.activeElement !== inp) inp.value = customActive ? String(batchFactor) : "";
    grp.classList.toggle("batch-on", batchFactor !== 1);
  }

  // Re-run every ingredient/method section in `root`.
  function apply() {
    for (const h2 of root.querySelectorAll("h2")) {
      const t = h2.textContent.trim().toLowerCase();
      if (t === "ingredients") applyToIngredients(h2);
      else if (t === "method" || t === "directions") applyToMethod(h2);
    }
  }

  return {
    apply,
    get factor() { return batchFactor; },
    // page batch multiplier; 1 turns batch scaling off
    setFactor(v) {
      batchFactor = Number.isFinite(v) && v > 0 && v <= 100 ? v : 1;
      apply();
    },
    reset() { batchFactor = 1; },
  };
}
