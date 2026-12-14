// Shopping list exports: file downloads and the Tampermonkey handoff.
//
// The store ZIP saved on the Shopping List page stays in this browser's
// localStorage; nothing is sent anywhere.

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
  return { zip: String(s.zip || "").replace(/[^\d-]/g, "").slice(0, 10) };
}

export function saveApiSettings(s) {
  try { localStorage.setItem(API_KEY, JSON.stringify(s)); return true; } catch { return false; }
}



