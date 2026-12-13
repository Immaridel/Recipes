// ==UserScript==
// @name         Recipe Shopping List (grocery helper)
// @namespace    https://immaridel.com/recipes
// @version      1.0.0
// @description  Captures the shopping list from the Cameron family recipe site and uses it on Walmart, Kroger and Harris Teeter: a floating panel you can click to search, plus a cart check that strikes out what is already in the cart and flags short quantities.
// @match        https://immaridel.com/*
// @match        https://*.immaridel.com/*
// @match        http://127.0.0.1:8137/*
// @match        https://www.walmart.com/*
// @match        https://www.kroger.com/*
// @match        https://www.harristeeter.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

/*
 * Installed from the Shopping List page (Site → Shopping List → the side dock:
 * Export to Tampermonkey). The recipe page writes the list into two places:
 *
 *   <script type="application/ld+json" id="sl-data">   merged JSON-LD
 *   <li class="sl-row" data-sl-name data-sl-need data-sl-unit
 *         data-sl-buy data-sl-recipes>                 one row per ingredient
 *
 * This script reads those, then keeps the list in GM storage, which — unlike
 * localStorage — is shared by every site the script runs on. localStorage is
 * per origin, so it only ever holds the copy for the page it was read from.
 *
 * Store selectors below are best-effort: shop front-ends change without
 * notice, so each lookup has several candidates and a text-based fallback.
 * When a cart cannot be read the panel says so instead of guessing.
 */

(function () {
  "use strict";

  const KEY = "recipeS…t.v1";
  const isRecipeSite = /(^|\.)immaridel\.com$/.test(location.hostname) || location.hostname === "127.0.0.1";

  /* ---------------------------------------------------------- storage */

  const hasGM = typeof GM_getValue === "function" && typeof GM_setValue === "function";

  function save(payload) {
    if (hasGM) GM_setValue(KEY, JSON.stringify(payload));
    try { localStorage.setItem(KEY, JSON.stringify(payload)); } catch (e) { /* quota / private mode */ }
  }

  function load() {
    let raw = null;
    if (hasGM) raw = GM_getValue(KEY, null);
    if (!raw) { try { raw = localStorage.getItem(KEY); } catch (e) { /* ignore */ } }
    if (!raw) return null;
    try {
      const p = JSON.parse(raw);
      return Array.isArray(p.items) && p.items.length ? p : null;
    } catch (e) {
      return null;
    }
  }

  /* ------------------------------------------------------ capture */

  // Read the merged list out of the page the site renders.
  function captureFromPage() {
    const rows = [...document.querySelectorAll("[data-sl-name]")].map((li) => ({
      name: li.dataset.slName || "",
      need: li.dataset.slNeed || "",
      unit: li.dataset.slUnit || "",
      buy: li.dataset.slBuy || "",
      recipes: li.dataset.slRecipes || "",
    }));
    let jsonld = "";
    const el = document.getElementById("sl-data");
    if (el) jsonld = (el.textContent || "").trim();
    if (!rows.length && !jsonld) return null;
    const payload = { at: Date.now(), host: location.hostname, source: location.href, items: rows, jsonld };
    save(payload);
    return payload;
  }

  function addCaptureButton() {
    if (document.getElementById("rsl-capture")) return;
    if (!document.getElementById("sl-data") && !document.querySelector("[data-sl-name]")) return;
    const b = document.createElement("button");
    b.id = "rsl-capture";
    b.type = "button";
    b.textContent = "Send this list to the grocery userscript";
    b.style.cssText =
      "position:fixed;z-index:99999;bottom:1rem;left:1rem;padding:.5rem .85rem;" +
      "border:1px solid #888;border-radius:8px;background:#fff;color:#111;font:inherit;" +
      "font-size:.85rem;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.18)";
    b.addEventListener("click", () => {
      const p = captureFromPage();
      b.textContent = p ? `Captured ${p.items.length} items.` : "Nothing to capture on this page.";
      setTimeout(() => (b.textContent = "Send this list to the grocery userscript"), 2500);
    });
    document.body.appendChild(b);
  }

  /* ------------------------------------------------------ store config */

  const STORES = {
    "www.walmart.com": {
      name: "Walmart",
      search: ['input[name="q"]', "#search-input", 'input[aria-label*="search" i]', 'input[type="search"]'],
      form: ['form[action*="/search"]', "form"],
      cart: ["li[data-item-id]", "div[data-item-id]", '[data-item-type="primary"]', "#cart-items li"],
      cartUrl: "/cart",
    },
    "www.kroger.com": {
      name: "Kroger",
      search: ["#keywords", 'input[name="keywords"]', 'input[aria-label*="search" i]', 'input[type="search"]'],
      form: ['form[action*="/c/"]', 'form[action*="search"]', "form"],
      cart: ['[data-test="lineItem"]', ".lineItem", "[data-line-item]", "#cart-line-items li"],
      cartUrl: "/cart/cart-summary",
    },
    "www.harristeeter.com": {
      name: "Harris Teeter",
      search: ['input[name="searchTerm"]', "#search-text", 'input[aria-label*="search" i]', 'input[type="search"]'],
      form: ['form[action*="search"]', "form"],
      cart: [".cart-item", '[data-testid*="line" i]', ".basket-item", "#cart li"],
      cartUrl: "/cart",
    },
  };

  const store = STORES[location.hostname];

  const first = (selectors, root = document) => {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      if (el && el.offsetParent !== null) return el;
    }
    return null;
  };

  /* ------------------------------------------------ text matching helpers */

  const STOP = new Set([
    "and", "the", "of", "for", "with", "each", "per", "approx", "pkg", "package", "ct", "count",
    "large", "fresh", "whole", "organic", "natural", "boneless", "skinless", "unsalted", "salted",
  ]);

  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9\s/._-]/g, " ").replace(/\s+/g, " ").trim();

  const tokens = (s) => norm(s).split(" ").filter((w) => w && !STOP.has(w));

  // Head noun: the last content word, which is what the recipes and the
  // shelves agree on ("tomato sauce" → sauce, "garlic cloves" → cloves).
  const head = (s) => {
    const t = tokens(s);
    return t.length ? t[t.length - 1] : "";
  };

  function score(listName, cartTitle) {
    const a = new Set(tokens(listName));
    const b = new Set(tokens(cartTitle));
    if (!a.size || !b.size) return 0;
    let hits = 0;
    for (const w of a) if (b.has(w)) hits++;
    let s = hits / Math.min(a.size, b.size);
    if (head(listName) === head(cartTitle)) s += 0.5;
    return s;
  }

  // Pack size of a shelf item, in ounces where it can be worked out.
  const OZ = { oz: 1, "fl oz": 1, lb: 16, lbs: 16, pound: 16, pounds: 16, g: 0.035274, kg: 35.274, ml: 0.033814, l: 33.814, qt: 32, pt: 16, gal: 128 };
  function sizeOz(text) {
    const t = norm(text);
    let best = 0;
    const rx = /(\d+(?:\.\d+)?)\s*(fl oz|oz|lbs?|pounds?|kg|g|ml|l|qt|pt|gal)\b/g;
    let m;
    while ((m = rx.exec(t))) {
      const v = parseFloat(m[1]) * (OZ[m[2]] || 0);
      if (v > best) best = v;
    }
    const ct = t.match(/(\d+)\s*(?:ct|count|pack|pk)\b/);
    if (ct && !best) best = parseFloat(ct[1]); // count-based: treat as units
    return best;
  }

  // What the recipe needs, in ounces (or plain count when unit is "").
  function needOz(item) {
    const src = `${item.buy || ""} ${item.need || ""}`;
    const unit = norm(item.unit);
    if (!unit) {
      const n = parseFloat(String(item.need || "").match(/\d+(\.\d+)?/)?.[0] || "0");
      return { need: n, unit: "" };
    }
    const factor = OZ[unit] || 1; // the site stores oz/lb/g/kg/ml/l/pt/qt/gal
    const n = parseFloat(String(item.need || "").match(/[\d.]+/)?.[0] || "0");
    return { need: n * (unit === "count" ? 1 : factor), unit };
  }

  /* ------------------------------------------------------------ cart read */

  function readCart() {
    if (!store) return null;
    const nodes = [];
    for (const sel of store.cart) {
      const found = [...document.querySelectorAll(sel)].filter((el) => el.offsetParent !== null);
      if (found.length) { nodes.push(...found); break; }
    }
    if (!nodes.length) return [];
    return nodes.map((el) => {
      const titleEl =
        el.querySelector('[data-hook="product-title"], .spark-text, a[aria-label], h2, h3, .product-title, [class*="title" i]');
      const qtyEl = el.querySelector('[data-hook="item-qty"], [class*="qty" i], [name*="quantity" i], select, input[type="number"]');
      const qty = qtyEl ? parseFloat(qtyEl.value || qtyEl.textContent || "1") || 1 : 1;
      const title = (titleEl?.getAttribute("aria-label") || titleEl?.textContent || el.textContent || "").replace(/\s+/g, " ").trim();
      return { title, qty: Math.max(1, Math.round(qty)), el };
    });
  }

  /* ------------------------------------------------------------- compare */

  // matched  → in the cart in the right amount (strike it out)
  // short    → the item is there but the quantity is not enough (amber)
  function compare(list, cart) {
    return list.map((item) => {
      const { need } = needOz(item);
      let best = null;
      let bestScore = 0;
      for (const c of cart) {
        const s = score(item.name, c.title);
        if (s > bestScore) { bestScore = s; best = c; }
      }
      if (!best || bestScore < 1.0) return { item, status: "missing", cart: null };
      const have = sizeOz(best.title) * best.qty || best.qty;
      if (!need || have + 1e-6 >= need) return { item, status: "matched", cart: best, have };
      return { item, status: "short", cart: best, have, short: need - have };
    });
  }

  /* ------------------------------------------------------------- panel */

  const CSS = `
#rsl-panel{position:fixed;right:14px;bottom:14px;z-index:99998;width:min(24rem,calc(100vw - 28px));
  max-height:min(70vh,34rem);display:flex;flex-direction:column;background:#fff;color:#111;
  border:1px solid #bbb;border-radius:12px;box-shadow:0 12px 34px rgba(0,0,0,.25);
  font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
#rsl-panel h2{margin:0;padding:.6rem .8rem;font-size:.8rem;letter-spacing:.06em;text-transform:uppercase;
  color:#555;border-bottom:1px solid #ddd;display:flex;gap:.5rem;align-items:center}
#rsl-panel h2 b{color:#111}
#rsl-panel .rsl-spacer{flex:1}
#rsl-panel button{font:inherit;border:1px solid #bbb;background:#f2f2f2;color:#111;border-radius:7px;
  padding:.25rem .5rem;cursor:pointer}
#rsl-panel ol{list-style:none;margin:0;padding:.35rem .5rem;overflow:auto}
#rsl-panel li{display:flex;gap:.5rem;align-items:baseline;padding:.4rem .35rem;border-bottom:1px solid #eee}
#rsl-panel .rsl-name{flex:1;cursor:pointer;text-decoration:underline dotted}
.rsl-matched .rsl-name,.rsl-matched .rsl-need{text-decoration:line-through;color:#7a7a7a}
.rsl-matched{opacity:.75}
.rsl-short .rsl-name{color:#8a5300}
.rsl-short .rsl-flag{color:#8a5300;font-weight:700}
.rsl-matched .rsl-flag{color:#2e7d32}
.rsl-need{font-variant-numeric:tabular-nums;color:#333;font-size:.85rem}
.rsl-flag{font-size:.75rem;font-weight:700}
#rsl-panel .rsl-foot{padding:.45rem .8rem;border-top:1px solid #ddd;color:#555;font-size:.75rem}
#rsl-tab{position:fixed;right:0;bottom:14px;z-index:99998;padding:.5rem .7rem;border:1px solid #bbb;
  border-right:0;border-radius:10px 0 0 10px;background:#fff;color:#111;cursor:pointer;font:600 13px system-ui,sans-serif}
`;

  let open = true;

  function injectCss() {
    if (document.getElementById("rsl-css")) return;
    const s = document.createElement("style");
    s.id = "rsl-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function typeIntoSearch(text) {
    const input = first(store.search);
    if (!input) { flash("No search box found on this page."); return false; }
    input.focus();
    input.value = text;
    for (const type of ["input", "change"]) {
      input.dispatchEvent(new Event(type, { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " " }));
    }
    return input;
  }

  function searchFor(item, submit) {
    const input = typeIntoSearch(item.name);
    if (!input || !submit) return;
    const form = first(store.form, input.closest("form") ? input.closest("form").parentElement : document);
    if (form && form.contains(input)) form.requestSubmit ? form.requestSubmit() : form.submit();
    else input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
  }

  let flashTimer = 0;
  function flash(text) {
    const foot = document.querySelector("#rsl-panel .rsl-foot");
    if (!foot) return;
    foot.textContent = text;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => render(), 3500);
  }

  function render() {
    const payload = load();
    const panel = document.getElementById("rsl-panel");
    if (!panel) return;
    if (!payload || !payload.items?.length) {
      panel.innerHTML = `<h2>Grocery list <span class="rsl-spacer"></span></h2>
        <div class="rsl-foot">Nothing captured yet. Open the Shopping List on the recipe site and press
        “Send this list to the grocery userscript”.</div>`;
      return;
    }
    const cart = readCart() || [];
    const rows = compare(payload.items, cart);
    const done = rows.filter((r) => r.status === "matched").length;
    panel.innerHTML =
      `<h2>Grocery list <b>${done}/${rows.length}</b><span class="rsl-spacer"></span>
         <button type="button" data-rsl="cart">Check cart</button>
         <button type="button" data-rsl="close">Hide</button></h2>
       <ol>${rows
         .map((r, i) => {
           const flag =
             r.status === "matched" ? '<span class="rsl-flag">in cart</span>'
             : r.status === "short" ? `<span class="rsl-flag">short ${fmt(r.short)}</span>`
             : "";
           const need = r.item.buy || [r.item.need, r.item.unit].filter(Boolean).join(" ");
           return `<li class="rsl-${r.status}" data-i="${i}">
             <span class="rsl-name" title="Type “${esc(r.item.name)}” into the search box">${esc(r.item.name)}</span>
             <span class="rsl-need">${esc(need)}</span>${flag}
             <button type="button" data-search="${i}" title="Search this item">⌕</button>
           </li>`;
         })
         .join("")}</ol>
       <div class="rsl-foot">${cart.length ? `Cart: ${cart.length} line${cart.length === 1 ? "" : "s"} read.` : "Cart not read (open the cart, then Check cart)."} Captured ${when(payload.at)}${hasGM ? "" : " — GM storage unavailable, list is this-site only."}</div>`;

    panel.querySelectorAll("[data-search]").forEach((b) =>
      b.addEventListener("click", () => {
        const it = payload.items[+b.dataset.search];
        searchFor(it, true);
      })
    );
    panel.querySelectorAll("[data-i] .rsl-name").forEach((sp) =>
      sp.addEventListener("click", () => {
        const it = payload.items[+sp.closest("li").dataset.i];
        typeIntoSearch(it.name);
        flash(`Typed “${it.name}” into the search box — press Enter to search.`);
      })
    );
    panel.querySelector('[data-rsl="cart"]')?.addEventListener("click", render);
    panel.querySelector('[data-rsl="close"]')?.addEventListener("click", () => {
      open = false;
      panel.hidden = true;
      showTab();
    });
  }

  const fmt = (n) => (n >= 10 ? String(Math.round(n)) : String(Math.round(n * 4) / 4));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]}`);
  const when = (ms) => {
    const mins = Math.round((Date.now() - ms) / 60000);
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    return hrs < 48 ? `${hrs} h ago` : new Date(ms).toLocaleDateString();
  };

  function showTab() {
    let tab = document.getElementById("rsl-tab");
    if (!tab) {
      tab = document.createElement("button");
      tab.id = "rsl-tab";
      tab.type = "button";
      tab.textContent = "Grocery list";
      tab.addEventListener("click", () => {
        open = true;
        const p = document.getElementById("rsl-panel");
        if (p) p.hidden = false;
        tab.remove();
        render();
      });
      document.body.appendChild(tab);
    }
    return tab;
  }

  function mountPanel() {
    injectCss();
    if (!document.getElementById("rsl-panel")) {
      const p = document.createElement("section");
      p.id = "rsl-panel";
      p.setAttribute("aria-label", "Shopping list from the recipe site");
      document.body.appendChild(p);
    }
    if (open) {
      render();
      document.getElementById("rsl-tab")?.remove();
    } else {
      showTab();
    }
    // The cart is rendered late on these sites; re-check it a few times while
    // you shop so the strikethrough keeps up.
    clearTimeout(mountPanel.t);
    mountPanel.t = setTimeout(() => open && render(), 4000);
  }

  /* ------------------------------------------------------------ boot */

  if (isRecipeSite) {
    addCaptureButton();
    const obs = new MutationObserver(() => {
      if (!document.getElementById("rsl-capture")) addCaptureButton();
    });
    obs.observe(document.body, { childList: true, subtree: true });
  } else if (store) {
    mountPanel();
  }

  if (typeof GM_registerMenuCommand === "function") {
    GM_registerMenuCommand("Capture the list on this page", () => {
      const p = captureFromPage();
      if (!p) alert("This page has no shopping list on it. Open the recipe site’s Shopping List page.");
      else alert(`Captured ${p.items.length} items.`);
    });
    GM_registerMenuCommand("Show the grocery list panel", () => { open = true; mountPanel(); });
    GM_registerMenuCommand("Clear the captured list", () => {
      if (hasGM) GM_setValue(KEY, "");
      try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
      render();
    });
  }
})();
