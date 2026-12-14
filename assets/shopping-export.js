// Shopping list exports: file downloads, the Tampermonkey handoff, and the
// Walmart store handoff.
//
// Hard limit, checked against the vendor's docs: Walmart's cart handoff
// (/sc/cart/addToCart) needs numeric itemIds, only handed out by the Walmart
// Open API (developer key required). A static, key-less page cannot do it,
// so that path degrades to opening Walmart's site with your ZIP. Credentials
// you do enter stay in this browser's localStorage; nothing is sent anywhere
// but the vendor API.

import { toPlainText, toJsonLd } from "./shopping.js";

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

export function walmartHomeUrl(zip) {
  return `https://www.walmart.com${zip ? `/?zip=${encodeURIComponent(zip)}` : ""}`;
}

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
  return `<ol class="tm-steps">
      <li>Install Tampermonkey for your browser (${b}):
        <a class="sl-btn" href="${EXT_LINKS[b]}" target="_blank" rel="noopener">Get Tampermonkey</a>
      </li>
      <li>Install the shopping-list script (Tampermonkey shows an install page
        for <code>.user.js</code> links):
        <a class="sl-btn" href="${link}">Install shopping-list.user.js</a>
      </li>
    </ol>`;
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
    <button type="button" class="sl-btn" data-st-save>Save settings</button>
    <span class="sl-note" data-st-state></span>`;
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]}`);

/* ------------------------------------------------------------- Walmart */

// Documented cart handoff: comma-separated itemId_qty pairs.
export function walmartCartUrl(items) {
  const pairs = items.map((it) => `${it.itemId}_${it.qty || 1}`).join(",");
  return `https://www.walmart.com/sc/cart/addToCart?items=${pairs}`;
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


