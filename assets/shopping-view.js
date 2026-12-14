// The Shopping List page: recipe entries on top (each with its own Batch
// Size control and a Remove button), the merged list underneath, and the
// dock that carries the exports. Rendered into #content by the router in
// help.js; the dock lives in <body> so it survives page re-renders.

import { createIngredientSections } from "./ingredient-dom.js";
import { aggregate, toJsonLd, fmtBatch } from "./shopping.js";
import {
  exportPlain,
  exportJsonLd,
  tampermonkeyHtml,
  loadApiSettings,
  saveApiSettings,
  settingsFormHtml,
  walmartCartUrl,
  walmartLookupItems,
  walmartHomeUrl,
} from "./shopping-export.js";

const DOCK_KEY = "recipes-sl-dock";
const REMOVED_KEY = "recipes-sl-removed";

// Ingredient keys the shopper individually removed from the merged list.
let removed = null;
function loadRemoved() {
  if (removed) return removed;
  removed = new Set();
  try {
    for (const k of JSON.parse(localStorage.getItem(REMOVED_KEY) || "[]")) removed.add(String(k));
  } catch {
    /* corrupt storage: start empty */
  }
  return removed;
}
function saveRemoved() {
  try {
    localStorage.setItem(REMOVED_KEY, JSON.stringify([...removed]));
  } catch {
    /* storage full/blocked: removal stays for this session only */
  }
}

let ctx = null; // { content, items, rules, getText, entries, onChange, onRemove, onClear }
let dock = null;
let model = null;
let cards = new Map(); // path -> { el, ctrl }
let mqNarrow = null;
let pageWired = false;

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]}`);

// Bullets of a recipe's ## Ingredients section, subsections flattened.
export function ingredientBullets(md) {
  const out = [];
  let inSec = false;
  for (const line of md.split(/\r?\n/)) {
    const h = /^(#{2,6})[ \t]+(.*)$/.exec(line);
    if (h) {
      if (h[1].length === 2) inSec = /^ingredients\s*:?$/i.test(h[2].trim());
      continue;
    }
    if (!inSec) continue;
    const b = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (b && b[1].trim()) out.push(b[1].trim());
  }
  return out;
}

const titleOf = (path, entries, md) =>
  entries.get(path)?.title || md.match(/^#\s+(.+)$/m)?.[1] || path.replace(/^Recipes\//, "").replace(/\.md$/, "").replace(/-/g, " ");

/* ------------------------------------------------------------ page */

export async function renderShoppingPage(c) {
  ctx = c;
  const { content, items, getText, entries } = ctx;

  const recipes = [];
  const gone = [];
  for (const it of items) {
    const md = await getText(it.path).catch(() => null);
    if (!md) { gone.push(it.path); continue; }
    recipes.push({ path: it.path, title: titleOf(it.path, entries, md), batch: it.batch, md });
  }

  content.innerHTML =
    `<article class="prose fade sl-page">
      <h1>Shopping List</h1>
      <p class="sl-lede">Recipes you added, newest first. Each one keeps its own
        Batch Size; the merged list below adds every recipe's amounts together and
        suggests the packages to actually buy.</p>
      ${gone.length ? `<p class="sl-note">Removed from the list (the recipe file is gone): ${gone.map(esc).join(", ")}</p>` : ""}
      ${
        recipes.length
          ? `<section class="sl-recipes"><h2>Recipes on the list</h2>
               <div class="sl-cards">${recipes.map(cardHtml).join("")}</div></section>
             <section class="sl-merged"><h2>Shopping List</h2>
               <div class="sl-merged-head" id="sl-merged-head"></div>
               <ul class="sl-rows" id="sl-rows"></ul></section>`
          : `<p class="sl-empty">Nothing on the list yet. Open a recipe and press
               <strong>Shopping List</strong> &rarr; <strong>Add to Shopping List</strong>.</p>`
      }
      <script type="application/ld+json" id="sl-data">{}</script>
    </article>`;

  cards = new Map();
  for (const r of recipes) {
    const el = content.querySelector(`.sl-card[data-path="${cssEsc(r.path)}"]`);
    if (!el) continue;
    // each card carries its own Batch Size control; changes persist to storage
    const ctrl = createIngredientSections(el, () => ctx.rules(), (f) => ctx.onBatch(r.path, f));
    ctrl.setFactor(r.batch); // applies this recipe's batch size + rules
    cards.set(r.path, { el, ctrl });
  }

  if (!pageWired) {
    pageWired = true;
    content.addEventListener("click", (e) => {
      const del = e.target.closest("[data-del]");
      if (del) ctx.onRemove(del.dataset.del);
      const slDel = e.target.closest("[data-sl-del]");
      if (slDel) {
        loadRemoved().add(slDel.dataset.slDel);
        saveRemoved();
        refreshMerged();
      }
      if (e.target.closest("#sl-restore")) {
        loadRemoved().clear();
        saveRemoved();
        refreshMerged();
      }
    });
  }

  refreshMerged();
  mountDock();
  return model;
}

const cssEsc = (s) => (window.CSS?.escape ? CSS.escape(s) : s.replace(/["\\]/g, "\\$&"));

const cardHtml = (r) =>
  `<div class="sl-card" data-path="${esc(r.path)}">
     <div class="sl-card-head">
       <h3 class="sl-card-title"><a href="#/${esc(r.path)}">${esc(r.title)}</a></h3>
       <div class="sl-card-tools">
         <span class="sl-card-batch" data-batch>${r.batch === 1 ? "as written" : `batch ${esc(fmtBatch(r.batch))}×`}</span>
         <button type="button" class="sl-btn sl-danger" data-del="${esc(r.path)}"
           title="Take this recipe off the shopping list">Remove</button>
       </div>
     </div>
     <h2 class="sl-card-h">Ingredients</h2>
     <ul>${ingredientBullets(r.md).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
   </div>`;

// Ingredient bullets as the card now shows them: scaled by this recipe's
// batch size, with rule exclusions applied.
function cardLines(path) {
  const c = cards.get(path);
  if (!c) return [];
  return [...c.el.querySelectorAll("li")]
    .filter((li) => !li.classList.contains("li-excluded"))
    .map((li) => (li.textContent || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

// Recompute the merged list (called after any batch change). help.js calls
// this through the export once a card's batch size has been persisted.
export function refreshShopping() {
  return refreshMerged();
}

function refreshMerged() {
  const recipes = ctx.items.map((it) => ({
    path: it.path,
    title: ctx.entries.get(it.path)?.title || it.path.replace(/^Recipes\//, "").replace(/\.md$/, "").replace(/-/g, " "),
    batch: it.batch,
    lines: cardLines(it.path),
  }));
  model = aggregate(recipes, loadRemoved());
  model.meta = { host: document.location.origin || "", date: new Date().toISOString().slice(0, 10) };

  const head = document.getElementById("sl-merged-head");
  const rows = document.getElementById("sl-rows");
  if (head)
    head.innerHTML = `<p class="sl-note">${model.rows.length} item${
      model.rows.length === 1 ? "" : "s"
    }, summed across ${model.recipes.length} recipe${
      model.recipes.length === 1 ? "" : "s"
    } at their batch sizes. Package advice uses the can, jar or box sizes the recipes name.</p>${
      removed && removed.size
        ? `<button type="button" class="sl-btn sl-restore" id="sl-restore">Restore ${
            removed.size
          } removed item${removed.size === 1 ? "" : "s"}</button>`
        : ""
    }`;
  if (rows) rows.innerHTML = model.rows.map(rowHtml).join("");

  // keep each card's batch label in sync with its own Batch Size control
  for (const it of ctx.items) {
    const span = cards.get(it.path)?.el.querySelector(".sl-card-batch");
    if (span) span.textContent = it.batch === 1 ? "as written" : `batch ${fmtBatch(it.batch)}×`;
  }

  const data = document.getElementById("sl-data");
  if (data) data.textContent = JSON.stringify(toJsonLd(model, model.meta)).replace(/<\//g, "<\\/");
  return model;
}

function rowHtml(row) { // eslint-disable-line
  const src = row.sources
    .map((s) => `${esc(s.title)}${s.batch !== 1 ? ` (${esc(fmtBatch(s.batch))}×)` : ""}`)
    .join(" · ");
  const mixed = row.mixed.length
    ? ` <span class="sl-row-mixed">also ${row.mixed.map((m) => `${esc(String(m.n))} ${esc(m.unit)}`).join(", ")}</span>`
    : "";
  const buy = row.buy
    ? `<span class="sl-row-buy">buy ${esc(row.buy)}${
        row.packs.leftover > 0
          ? ` <em class="sl-row-left">about ${esc(String(round2(row.packs.leftover)))} ${esc(row.unit)} extra</em>`
          : ""
      }</span>`
    : row.packs
      ? `<span class="sl-row-buy">${esc(row.needed)} ${esc(row.unit)}${row.observed ? "" : " (no package sizes in these recipes)"}</span>`
      : "";
  return `<li class="sl-row" data-sl-name="${esc(row.name)}" data-sl-need="${esc(String(row.qty || row.counts || ""))}"
      data-sl-unit="${esc(row.unit)}" data-sl-buy="${esc(row.buy || "")}" data-sl-recipes="${esc(src)}">
    <button type="button" class="sl-row-del" data-sl-del="${esc(row.key)}" title="Remove from this list" aria-label="Remove ${esc(row.name)} from this list">&times;</button>
    <span class="sl-row-name">${esc(row.name)}</span>
    <span class="sl-row-need">${esc(row.needed)}</span>${mixed}${buy}
    <span class="sl-row-src" title="from these recipes">${src}</span>
  </li>`;
}

const round2 = (n) => Math.round(n * 100) / 100;

/* ------------------------------------------------------------ dock */

function dockHtml() {
  return `<button class="sl-dock-arrow" type="button" aria-expanded="true" aria-controls="sl-dock-body"
      aria-label="Shopping list tools">
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none"
        stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
    <div class="sl-dock-body" id="sl-dock-body">
      <h2 class="sl-dock-title">Shopping List</h2>
      <div class="sl-dock-sec">
        <h3>Export to File</h3>
        <div class="sl-btns">
          <button type="button" class="sl-btn" data-x="plain">Plain Text</button>
          <button type="button" class="sl-btn" data-x="jsonld">JSON-LD</button>
        </div>
      </div>
      <div class="sl-dock-sec">
        <button class="sl-acc" type="button" aria-expanded="false" data-acc="tm">Export to Tampermonkey</button>
        <div class="sl-acc-body" data-body="tm" hidden></div>
      </div>
      <div class="sl-dock-sec">
        <button class="sl-acc" type="button" aria-expanded="false" data-acc="walmart">Export to Walmart.com</button>
        <div class="sl-acc-body" data-body="walmart" hidden></div>
      </div>
      <div class="sl-dock-sec">
        <button class="sl-acc" type="button" aria-expanded="false" data-acc="settings">Store settings</button>
        <div class="sl-acc-body" data-body="settings" hidden></div>
      </div>
      <div class="sl-dock-sec">
        <button type="button" class="sl-btn sl-danger" data-x="clear">Clear list</button>
      </div>
      <p class="sl-dock-msg" role="status"></p>
    </div>`;
}

function mountDock() {
  if (!dock) {
    dock = document.createElement("aside");
    dock.id = "sl-dock";
    dock.className = "sl-dock";
    dock.setAttribute("aria-label", "Shopping list tools");
    document.body.append(dock);
    wireDock();
  }
  dock.innerHTML = dockHtml();
  setCollapsed(effectiveCollapsed(), true);

  mqNarrow = mqNarrow ?? window.matchMedia("(max-width: 920px)");
  mqNarrow.onchange = () => {
    if (mqNarrow.matches) setCollapsed(true); // small screen: get out of the way
  };
  if (mqNarrow.matches) setCollapsed(true);
}

export function unmountDock() {
  dock?.remove();
  dock = null;
  if (mqNarrow) mqNarrow.onchange = null;
}

const readCollapsed = () => localStorage.getItem(DOCK_KEY) === "collapsed";

function effectiveCollapsed() {
  return window.matchMedia("(max-width: 920px)").matches || readCollapsed();
}

function setCollapsed(on, initial = false) {
  if (!dock) return;
  dock.dataset.collapsed = String(on);
  dock.classList.toggle("sl-collapsed", on); // CSS keys off this class, not the dataset
  dock.querySelector(".sl-dock-arrow")?.setAttribute("aria-expanded", String(!on));
  if (!initial) {
    try { localStorage.setItem(DOCK_KEY, on ? "collapsed" : "open"); } catch { /* private mode */ }
  }
}

function msg(text, isError = false) {
  const p = dock?.querySelector(".sl-dock-msg");
  if (!p) return;
  p.textContent = text;
  p.classList.toggle("sl-msg-err", isError);
}

function wireDock() {
  dock.addEventListener("click", async (e) => {
    const arrow = e.target.closest(".sl-dock-arrow");
    if (arrow) return setCollapsed(dock.dataset.collapsed !== "true");

    const acc = e.target.closest("[data-acc]");
    if (acc) return toggleAcc(acc.dataset.acc, acc);

    const x = e.target.closest("[data-x]");
    if (x) return runExport(x.dataset.x);

    const st = e.target.closest("[data-st-save]");
    if (st) return saveSettings(st);
    const wm = e.target.closest("[data-wm]");
    if (wm) return storeHandoff(wm.dataset.wm);
  });
}

function toggleAcc(name, btn) {
  const body = dock.querySelector(`[data-body="${name}"]`);
  if (!body) return;
  const on = body.hidden;
  body.hidden = !on;
  btn.setAttribute("aria-expanded", String(on));
  if (!on) return;
  const s = loadApiSettings();
  if (name === "tm") body.innerHTML = tampermonkeyHtml();
  else if (name === "settings") body.innerHTML = settingsFormHtml(s);
  else if (name === "walmart")
    body.innerHTML = `<label class="sl-store-pick">ZIP
        <input type="text" inputmode="numeric" data-wm-zip value="${esc(s.zip || "")}" placeholder="ZIP for your store"></label>
      <div class="sl-btns">
        <button type="button" class="sl-btn" data-wm="links">Open Walmart list</button>
        <button type="button" class="sl-btn" data-wm="cart"${s.walmartKey ? "" : " disabled"}>Add to cart</button>
      </div>`;
}

function saveSettings(btn) {
  const v = (id) => dock.querySelector(`#${id}`)?.value ?? "";
  const s = {
    zip: v("st-zip"),
    walmartKey: v("st-wmkey"),
    walmartProxy: v("st-wmproxy"),
  };
  const ok = saveApiSettings(s);
  const state = dock.querySelector("[data-st-state]");
  if (state) state.textContent = ok ? "saved in this browser" : "could not save (storage blocked)";
  msg(ok ? "Store settings saved." : "Store settings could not be saved.", !ok);
  btn.disabled = false;
}

async function runExport(kind) {
  if (!model || !model.rows.length) return msg("The list is empty.", true);
  if (kind === "plain") {
    exportPlain(model, model.meta);
    return msg("Plain text downloaded.");
  }
  if (kind === "jsonld") {
    exportJsonLd(model, model.meta);
    return msg("JSON-LD downloaded.");
  }
  if (kind === "clear") {
    if (!window.confirm("Remove every recipe from the shopping list?")) return;
    ctx.onClear();
    return;
  }
}

/* ------------------------------------------------------ store flows */

function storeZip(s) {
  const typed = dock.querySelector("[data-wm-zip]")?.value.trim();
  return typed || s.zip || "";
}

async function storeHandoff(kind) {
  if (!model?.rows.length) return msg("The list is empty.", true);
  const s = loadApiSettings();
  const zip = storeZip(s);
  if (kind === "links" || !s.walmartKey) {
    window.open(walmartHomeUrl(zip), "_blank", "noopener");
    return;
  }
  btn_busy(true);
  msg("Looking items up at Walmart…");
  try {
    const items = await walmartLookupItems(model.rows, s);
    if (!items.length) {
      window.open(walmartHomeUrl(zip), "_blank", "noopener");
      return;
    }
    const url = walmartCartUrl(items);
    window.open(url, "_blank", "noopener");
    msg(`${items.length} of ${model.rows.length} items handed to Walmart's cart URL.`);
  } catch (err) {
    msg(`Walmart lookup failed: ${err.message}`, true);
  } finally {
    btn_busy(false);
  }
}

function btn_busy(on) {
  dock?.querySelectorAll("[data-wm]").forEach((b) => (b.disabled = on));
}
