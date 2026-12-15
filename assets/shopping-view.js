// The Shopping List page: recipe entries on top (each with its own Batch
// Size control and a Remove button), the merged list underneath, and the
// dock that carries the exports. Rendered into #content by the router in
// help.js; the dock lives in <body> so it survives page re-renders.

import { createIngredientSections } from "./ingredient-dom.js";
import { aggregate, toJsonLd, fmtBatch, CATEGORIES } from "./shopping.js";
import {
  exportPlain,
  SCRIPT_VERSION,
  extensionUrl,
  scriptUrl,
  loadApiSettings,
  saveApiSettings,
} from "./shopping-export.js";

const DOCK_KEY = "recipes-sl-dock";
const REMOVED_KEY = "recipes-sl-removed";

// Store websites the userscript attaches its cart-check sidebar to. Mirrors
// the STORES table in assets/shopping-list.user.js (Food 4 Less has two
// hosts; one link; Food Lion is dock-only until the userscript learns its
// API). Each button opens the store home with the saved ZIP.
const STORE_LINKS = [
  ["Walmart", "www.walmart.com"],
  ["Kroger", "www.kroger.com"],
  ["Bakers", "www.bakers.com"],
  ["City Market", "www.citymarket.com"],
  ["Dierbergs", "www.dierbergs.com"],
  ["Dillons", "www.dillons.com"],
  ["Food 4 Less", "www.food4less.com"],
  ["Food Lion", "www.foodlion.com"],
  ["Foods Co", "www.foodsco.com"],
  ["Fred Meyer", "www.fredmeyer.com"],
  ["Frys", "www.frysfood.com"],
  ["Harris Teeter", "www.harristeeter.com"],
  ["King Soopers", "www.kingsoopers.com"],
  ["Mariano's", "www.marianos.com"],
  ["Metro Market", "www.metromarket.net"],
  ["Pick n Save", "www.picknsave.com"],
  ["QFC", "www.qfc.com"],
  ["Ralphs", "www.ralphs.com"],
];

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
let clearArmTimer = null;
let pageWired = false;
let srcColors = new Map(); // path -> 0..SRC_COLORS-1 bar index

function disarmClear(btn) {
  delete btn.dataset.armed;
  btn.textContent = "Clear Shopping List";
}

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

  srcColors = srcColorMap(recipes.map((r) => r.path));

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
              <div class="sl-cols" id="sl-cols"></div></section>`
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
      const delCat = e.target.closest("[data-sl-delcat]");
      if (delCat) {
        if (delCat.dataset.armed) {
          for (const r of model.rows) if (r.cat === delCat.dataset.slDelcat) loadRemoved().add(r.key);
          saveRemoved();
          refreshMerged();
          return;
        }
        const n = model.rows.filter((r) => r.cat === delCat.dataset.slDelcat).length;
        delCat.dataset.armed = "1";
        delCat.textContent = `Click again to remove ${n} item${n === 1 ? "" : "s"}`;
        setTimeout(() => {
          delete delCat.dataset.armed;
          delCat.textContent = "Remove Items";
        }, 4000);
        return;
      }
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
       <h3 class="sl-card-title"><span class="sl-card-bars"><i class="sl-bar sl-b${srcColors.get(r.path) ?? 0}"></i></span><a href="#/${esc(r.path)}">${esc(r.title)}</a></h3>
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
  const cols = document.getElementById("sl-cols");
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
  if (cols) cols.innerHTML = categoryCols(model.rows);

  // keep each card's batch label in sync with its own Batch Size control
  for (const it of ctx.items) {
    const span = cards.get(it.path)?.el.querySelector(".sl-card-batch");
    if (span) span.textContent = it.batch === 1 ? "as written" : `batch ${fmtBatch(it.batch)}×`;
  }

  const data = document.getElementById("sl-data");
  if (data) data.textContent = JSON.stringify(toJsonLd(model, model.meta)).replace(/<\//g, "<\\/");
  return model;
}

// One deterministic color per recipe path, so the bar on a merged row keeps
// its hue across renders and list edits. Hashed into SRC_COLORS slots, then
// re-hashed onto the next free slot so every recipe on the list gets a
// different color when there are ≤ SRC_COLORS of them (more inevitably
// repeats). Built once per render from the visible recipes, so cards and
// merged rows always agree.
const SRC_COLORS = 10;

function srcColorMap(paths) {
  const map = new Map();
  const used = new Set();
  for (const path of paths) {
    if (map.has(path)) continue;
    let h = 0;
    for (let i = 0; i < path.length; i++) h = (h * 31 + path.charCodeAt(i)) >>> 0;
    let idx = h % SRC_COLORS;
    // Only advance while a free slot exists; once all SRC_COLORS are taken
    // (more recipes than colors) reuse the hashed slot instead of looping.
    if (used.size < SRC_COLORS) while (used.has(idx)) idx = (idx + 1) % SRC_COLORS;
    used.add(idx);
    map.set(path, idx);
  }
  return map;
}

function categoryCols(rows) {
  return CATEGORIES.map((cat) => {
    const inCat = rows.filter((r) => r.cat === cat.id);
    if (!inCat.length) return "";
    return `<section class="sl-col">
      <div class="sl-col-head">
        <h3>${esc(cat.label)}</h3>
        <button type="button" class="sl-btn sl-col-clear" data-sl-delcat="${cat.id}" title="Remove every item in ${esc(cat.label)} from the list">Remove Items</button>
      </div>
      <ul class="sl-rows">${inCat.map(rowHtml).join("")}</ul>
    </section>`;
  }).join("");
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
  const bars = row.sources
    .map((s) => `<i class="sl-bar sl-b${srcColors.get(s.path) ?? 0}" title="${esc(s.title)}"></i>`)
    .join("");
  return `<li class="sl-row" data-sl-name="${esc(row.name)}" data-sl-need="${esc(String(row.qty || row.counts || ""))}"
      data-sl-unit="${esc(row.unit)}" data-sl-buy="${esc(row.buy || "")}" data-sl-recipes="${esc(src)}">
    <span class="sl-row-bars">${bars}</span>
    <button type="button" class="sl-row-del" data-sl-del="${esc(row.key)}" title="Remove from this list" aria-label="Remove ${esc(row.name)} from this list">&times;</button>
    <span class="sl-row-name">${esc(row.name)}</span>
    <span class="sl-row-need">${esc(row.needed)}</span>${mixed}${buy}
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
      <button type="button" class="sl-btn sl-install" data-install hidden></button>
      <div class="sl-dock-sec">
        <div class="sl-zip-row">
          <input type="text" inputmode="numeric" data-sl-zip value="${esc(loadApiSettings().zip)}" placeholder="ZIP code" aria-label="ZIP code">
          <button type="button" class="sl-btn" data-sl-zip-save>Save</button>
        </div>
      </div>
      <div class="sl-dock-sec">
        <h3>Stores</h3>
        <div class="sl-store-grid">
          ${STORE_LINKS.map(([n, h]) => `<button type="button" class="sl-btn" data-store="${h}">${esc(n)}</button>`).join("")}
        </div>
      </div>
      <div class="sl-dock-sec">
        <div class="sl-btns">
          <button type="button" class="sl-btn sl-danger" data-x="clear">Clear Shopping List</button>
          <button type="button" class="sl-btn" data-x="plain"><svg class="sl-btn-ic" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="7" rx="1"/></svg>Printable List</button>
        </div>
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
  renderInstall();
  watchInstall();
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

    const inst = e.target.closest("[data-install]");
    if (inst) return clickInstall(inst);

    const x = e.target.closest("[data-x]");
    if (x) return runExport(x.dataset.x);

    const zs = e.target.closest("[data-sl-zip-save]");
    if (zs) return saveZip();
    const st = e.target.closest("[data-store]");
    if (st) return openStore(st.dataset.store);
  });
}

/* ------------------------------------------------- install handshake */

const BEACON_KEY = "recipes-sl-beacon.v1";
const ASKED_KEY = "recipes-sl-install-asked";
const INSTALL_GRACE_MS = 3000;
let installTimer = 0;
// Grace window: the userscript needs a moment to write its beacon after load,
// so stay hidden until then — otherwise fully-set-up users see a false red
// "install Tampermonkey" flash on every first paint.
const installGraceUntil = Date.now() + INSTALL_GRACE_MS;

// The userscript writes a version beacon into localStorage on the recipe
// site. No beacon + never asked → the extension itself is missing.
// Beacon absent-but-asked (or stale) → the script needs (re)installing.
// Beacon at the current version → ready; nothing to show.
function installState() {
  let b = null;
  try { b = JSON.parse(localStorage.getItem(BEACON_KEY) || "null"); } catch { b = null; }
  if (b && b.v === SCRIPT_VERSION) return "ready";
  if (b || localStorage.getItem(ASKED_KEY) === "1") return "script";
  return "tm";
}

function renderInstall() {
  const btn = dock?.querySelector("[data-install]");
  if (!btn) return;
  const state = installState();
  btn.hidden = state === "ready" || Date.now() < installGraceUntil;
  if (btn.hidden) return;
  btn.classList.toggle("sl-install-tm", state === "tm");
  btn.classList.toggle("sl-install-script", state === "script");
  btn.textContent = state === "tm"
    ? "Click here to install Tampermonkey"
    : "Install the Grocery List Script";
}

function clickInstall(btn) {
  const state = installState();
  if (state === "tm") {
    try { localStorage.setItem(ASKED_KEY, "1"); } catch { /* private mode */ }
    window.open(extensionUrl(), "_blank", "noopener");
  } else {
    window.open(scriptUrl(), "_blank", "noopener");
  }
  renderInstall();
}

// Re-render on the beacon's arrival (the userscript writes it from the page
// context, which does not fire storage events here — hence the polling).
function watchInstall() {
  if (installTimer) return; // mountDock re-runs on every render; watch once
  setTimeout(renderInstall, 1200);
  installTimer = setInterval(renderInstall, 2000);
  window.addEventListener("storage", (e) => {
    if (e.key === BEACON_KEY) renderInstall();
  });
}

async function runExport(kind) {
  if (!model || !model.rows.length) return msg("The list is empty.", true);
  if (kind === "plain") {
    exportPlain(model, model.meta);
    return msg("Plain text downloaded.");
  }
  if (kind === "clear") {
    const btn = dock.querySelector("[data-x='clear']");
    if (btn && btn.dataset.armed) {
      disarmClear(btn);
      ctx.onClear();
      return;
    }
    if (!btn) return;
    btn.dataset.armed = "1";
    btn.textContent = "Click again to clear";
    clearTimeout(clearArmTimer);
    clearArmTimer = setTimeout(() => disarmClear(btn), 4000);
  }
}

/* ------------------------------------------------------ store flows */

function saveZip() {
  const input = dock.querySelector("[data-sl-zip]");
  const zip = String(input?.value || "").replace(/[^\d-]/g, "").slice(0, 10);
  const ok = saveApiSettings({ zip });
  if (ok && input) input.value = zip;
  msg(ok ? "ZIP saved." : "ZIP could not be saved (storage blocked).", !ok);
}

function openStore(host) {
  const zip = loadApiSettings().zip;
  // A programmatic anchor click keeps the navigation identical to typing the
  // address: noreferrer strips the Referer header, which store WAFs (Akamai)
  // use to challenge navigations that arrive from another site. window.open
  // leaks the Referer and trips those challenges.
  const a = document.createElement("a");
  a.href = `https://${host}/${zip ? `?zip=${encodeURIComponent(zip)}` : ""}`;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
