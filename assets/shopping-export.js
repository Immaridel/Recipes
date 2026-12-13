// Shopping list exports: file downloads, the Tampermonkey handoff, and the
// Walmart / Kroger store handoffs.
//
// Hard limits, checked against the vendors' docs: Walmart's cart handoff
// (/sc/cart/addToCart) needs numeric itemIds, only handed out by the Walmart
// Open API (developer key required); Kroger's Locations/Products endpoints
// need a Bearer token from a developer app and send no CORS header, and the
// Cart API additionally needs the shopper's own OAuth token. A static,
// key-less page cannot do either, so every path degrades to store search
// links and says so out loud. Credentials you do enter stay in this
// browser's localStorage; nothing is sent anywhere but the vendor API.

import { toPlainText, toJsonLd, fmtBatch } from "./shopping.js";

export const API_KEY = "recipes-store-api";

/* ------------------------------------------------------------- files */

export function downloadText(filename, text, mime = "text/plain") {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const stamp = () => new Date().toISOString().slice(0, 10);

export function exportPlain(model, meta = {}) {
  downloadText(`shopping-list-${stamp()}.txt`, toPlainText(model, meta));
}

export function exportJsonLd(model, meta = {}) {
  downloadText(
    `shopping-list-${stamp()}.json`,
    JSON.stringify(toJsonLd(model, { ...meta, generated: new Date().toISOString() }), null, 2),
    "application/ld+json",
  );
}

export function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok ? Promise.resolve() : Promise.reject(new Error("copy failed"));
}

/* ------------------------------------------------------ tampermonkey */

const SCRIPT_PATH = "assets/shopping-list.user.js";

const EXT_LINKS = {
  chrome: "https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo",
  edge: "https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd",
  firefox: "https://addons.mozilla.org/firefox/addon/tampermonkey/",
  safari: "https://apps.apple.com/app/safari-userscripts/id1482765340",
  opera: "https://addons.opera.com/en/extensions/details/tampermonkey-beta/",
  brave: "https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo",
};

// Best guess at the browser, used only to pick the extension link.
export function detectBrowser() {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return "edge";
  if (/OPR\//.test(ua)) return "opera";
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return "safari";
  if (/CriOS\//.test(ua)) return "chrome";
  if (/Chrome\//.test(ua)) return navigator.brave ? "brave" : "chrome";
  return "chrome";
}

export function tampermonkeyHtml() {
  const b = detectBrowser();
  const link = document.location.origin
    ? new URL(SCRIPT_PATH, document.location.href).href
    : SCRIPT_PATH;
  return `<p>The userscript reads the list from this page, keeps it in your
      browser, and adds a floating button on Walmart, Kroger and Harris&nbsp;Teeter
      that opens it. Click an item to type it into that store's search box; items
      already in the cart get struck through, and an amount that does not match
      your list is marked in another colour.</p>
    <ol class="tm-steps">
      <li>Install Tampermonkey for your browser (${b}):
        <a class="sl-btn" href="${EXT_LINKS[b]}" target="_blank" rel="noopener">Get Tampermonkey</a>
        <button type="button" class="sl-btn" data-tm-ext>Download for your browser</button>
      </li>
      <li>Install the shopping-list script (Tampermonkey shows an install page
        for <code>.user.js</code> links):
        <a class="sl-btn" href="${link}" target="_blank" rel="noopener">Install shopping-list.user.js</a>
        <button type="button" class="sl-btn" data-tm-save>Save the script file</button>
      </li>
    </ol>
    <p class="sl-note">If your browser blocks the install link, save the file and
      paste it into Tampermonkey &rarr; Add new script.</p>`;
}

export function scriptFileText() {
  return fetch(SCRIPT_PATH, { cache: "no-store" }).then((r) =>
    r.ok ? r.text() : Promise.reject(new Error("script not found")),
  );
}

/* ------------------------------------------------------- store settings */

export function loadApiSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(API_KEY) || "{}"); } catch { s = {}; }
  if (!s || typeof s !== "object") s = {};
  const out = {
    zip: String(s.zip || "").replace(/[^\d-]/g, "").slice(0, 10),
    walmartKey: String(s.walmartKey || "").slice(0, 120),
    walmartProxy: String(s.walmartProxy || "").slice(0, 300),
    krogerToken: String(s.krogerToken || "").slice(0, 400),
    krogerProxy: String(s.krogerProxy || "").slice(0, 300),
    locationId: String(s.locationId || "").replace(/[^\w-]/g, "").slice(0, 24),
    banner: String(s.banner || "").slice(0, 40),
  };
  return out;
}

export function saveApiSettings(s) {
  try { localStorage.setItem(API_KEY, JSON.stringify(s)); return true; } catch { return false; }
}

export function settingsFormHtml(s) {
  return `<p class="sl-note">Everything here is optional. Without keys the
      buttons open store searches instead of filling a cart. Values are stored
      in this browser only and sent only to the vendor's own API (or to the
      proxy you name).</p>
    <label>ZIP code <input id="st-zip" type="text" inputmode="numeric" value="${esc(s.zip)}" placeholder="28806"></label>
    <label>Walmart developer key (<code>api.walmartlabs.com</code>)
      <input id="st-wmkey" type="text" value="${esc(s.walmartKey)}" placeholder="blank = search links only"></label>
    <label>Walmart proxy URL (optional, for browsers blocked by CORS)
      <input id="st-wmproxy" type="url" value="${esc(s.walmartProxy)}" placeholder="https://my-proxy/"></label>
    <label>Kroger API token (developer app Bearer token)
      <input id="st-krtoken" type="text" value="${esc(s.krogerToken)}" placeholder="blank = search links only"></label>
    <label>Kroger proxy URL (optional, the API sends no CORS header)
      <input id="st-krproxy" type="url" value="${esc(s.krogerProxy)}" placeholder="https://my-proxy/"></label>
    <button type="button" class="sl-btn" data-st-save>Save settings</button>
    <span class="sl-note" data-st-state></span>`;
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]}`);

/* ------------------------------------------------------------- Walmart */

export const walmartSearchUrl = (q) =>
  `https://www.walmart.com/search?q=${encodeURIComponent(q)}`;

// Documented cart handoff: comma-separated itemId_qty pairs, plus the store
// and, for pickup/delivery, the access point.
export function walmartCartUrl(items, storeId, ap) {
  const pairs = items.map((it) => `${it.itemId}_${it.qty || 1}`).join(",");
  let url = `https://www.walmart.com/sc/cart/addToCart?items=${pairs}`;
  if (storeId) url += `&storeId=${encodeURIComponent(storeId)}`;
  if (ap) url += `&ap=${encodeURIComponent(ap)}`;
  return url;
}

// api.walmartlabs.com needs a developer key and sends no CORS header, so a
// key-less browser page cannot look itemIds up. With a key (and a proxy when
// CORS complains) we can search and build the one-tab cart handoff.
export async function walmartLookupItems(rows, s) {
  if (!s.walmartKey) throw new Error("no Walmart developer key");
  const base = (s.walmartProxy || "https://api.walmartlabs.com/v1").replace(/\/+$/, "");
  const out = [];
  for (const row of rows.slice(0, 25)) {
    const u = `${base}/search?apiKey=${encodeURIComponent(s.walmartKey)}` +
      `&query=${encodeURIComponent(row.name)}&numItems=5`;
    const r = await fetch(u);
    if (!r.ok) throw new Error(`Walmart search failed: HTTP ${r.status}`);
    const j = await r.json();
    const best = (j.items || [])
      .filter((it) => it.itemId && it.salePrice > 0)
      .sort((a, b) => unitPrice(a) - unitPrice(b))[0];
    if (best)
      out.push({ name: row.name, itemId: best.itemId, qty: 1, price: best.salePrice, offerId: best.offerId });
  }
  return out;
}

// price per ounce when the title names a size, else the raw price
function unitPrice(it) {
  const m = /(\d+(?:\.\d+)?)\s*(oz|lb|g|kg|ml|ct|count)/i.exec(it.name || "");
  const size = m ? Number(m[1]) : 0;
  return size > 0 ? it.salePrice / size : it.salePrice;
}

/* -------------------------------------------------------------- Kroger */

export const KROGER_API = "https://api.kroger.com/v1";

async function krogerGet(path, s) {
  if (!s.krogerToken) throw new Error("no Kroger API token");
  const base = (s.krogerProxy || KROGER_API).replace(/\/+$/, "");
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${s.krogerToken}` } });
  if (r.status === 401) throw new Error("Kroger rejected the token (401)");
  if (!r.ok) throw new Error(`Kroger API failed: HTTP ${r.status}`);
  return r.json();
}

// Banner matters: near Asheville the Kroger banner is Harris Teeter.
export async function krogerLocations(zip, s) {
  const j = await krogerGet(`/locations?filter.zipCode.near=${encodeURIComponent(zip)}&filter.limit=20`, s);
  return (j.data || []).map((l) => ({
    id: l.locationId,
    banner: l.banner,
    name: l.store?.name || l.banner,
    chain: l.store?.chain?.name || l.banner,
    address: [l.store?.address?.lineOne, l.store?.address?.city, l.store?.address?.state]
      .filter(Boolean).join(", "),
    distance: l.distance,
  }));
}

export async function krogerProducts(term, locationId, s, limit = 8) {
  const j = await krogerGet(
    `/products?filter.term=${encodeURIComponent(term)}&filter.locationId=${encodeURIComponent(locationId)}&filter.limit=${limit}`,
    s,
  );
  return (j.data || []).map((p) => {
    const a = p.attributes || {};
    return {
      productId: p.productId,
      name: a.productName || term,
      upc: a.upc,
      size: a.size,
      sizeNum: sizeToOz(a.size),
      price: Number(a.price) || 0,
      unitPrice: a.size ? Number(a.unitPrice) : 0,
      isSmallest: !!a.isSmallest,
      url: `https://www.kroger.com/p/${encodeURIComponent(a.upc || a.productId)}`,
    };
  });
}

// Cheapest per ounce when the API gave us a size, otherwise the smallest
// package: "smallest first" is the honest stand-in for "cheapest".
export function pickCheapest(items) {
  const scored = items
    .filter((p) => p.productId)
    .map((p) => ({
      p,
      score: p.price && p.sizeNum ? p.price / p.sizeNum : p.unitPrice || p.price || Infinity,
    }))
    .filter((x) => Number.isFinite(x.score))
    .sort((a, b) => a.score - b.score || (a.p.sizeNum || 0) - (b.p.sizeNum || 0));
  return scored.length ? scored[0].p : null;
}

function sizeToOz(size) {
  const m = /(\d+(?:\.\d+)?)\s*(oz|lb|g|kg|ml|l|qt|pt|gal)\b/i.exec(String(size || ""));
  if (!m) return 0;
  const n = Number(m[1]);
  const u = m[2].toLowerCase();
  return { oz: 1, lb: 16, g: 1 / 28.3495, kg: 1000 / 28.3495, ml: 1 / 33.814, l: 1000 / 33.814, qt: 32, pt: 16, gal: 128 }[u] * n;
}

export const krogerSearchUrl = (q) =>
  `https://www.kroger.com/search?searchTerm=${encodeURIComponent(q)}`;

/* ------------------------------------------------ store handoff pages */

// One generated page holding the whole list with per-row store links. This
// is what a single tab can honestly do without vendor credentials: the list
// arrives built, and each row carries its own search/product/add link.
export function buildStorePage(model, rows, s, kind) {
  const head = kind === "walmart"
    ? { title: "Walmart list", note: "Walmart needs an item id before a cart can be filled automatically; without a developer key these links open each product search. The userscript can fill the cart from inside walmart.com." }
    : { title: "Kroger / Harris Teeter list", note: `Sign in on Kroger and pick your store${s.banner ? ` (${s.banner})` : ""} before adding. With a Kroger API token these rows link straight to the cheapest product at your store.` };
  const li = rows
    .map((row) => {
      const url = kind === "walmart" ? walmartSearchUrl(row.name) : krogerSearchUrl(row.name);
      const amount = row.buy || row.needed;
      return `<li><a href="${esc(url)}" target="_blank" rel="noopener">${esc(row.name)}</a>
        <span>${esc(amount)}</span>${
          row.product
            ? ` &middot; <a href="${esc(row.product.url)}" target="_blank" rel="noopener">${esc(row.product.name)}${row.product.size ? ` — ${esc(row.product.size)}` : ""}</a>`
            : ""
        }</li>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(head.title)}</title>
<style>body{font:16px/1.5 system-ui;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#111}
li{margin:.4rem 0}span{color:#555;margin-left:.4rem}h1{font-size:1.4rem}p{color:#555}</style>
</head><body>
<h1>${esc(head.title)}</h1>
<p>${esc(head.note)}</p>
<p>${model.recipes.map((r) => esc(r.title + (r.batch !== 1 ? ` (${fmtBatch(r.batch)}x)` : ""))).join(" · ")}</p>
<ul>${li}</ul>
</body></html>`;
}

export function openStorePage(html) {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const w = window.open(url, "_blank");
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return w;
}
