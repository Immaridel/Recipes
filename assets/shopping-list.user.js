// ==UserScript==
// @name         Recipe Shopping List (grocery helper)
// @namespace    https://immaridel.com/recipes
// @version      1.1.15
// @description  Captures the shopping list from the Cameron family recipe site and shows it in a collapsible right-edge sidebar on Walmart and every Kroger-group banner (Kroger, Harris Teeter, Fred Meyer, Ralphs, …). Click an item to search for it in this tab (ctrl/cmd-click opens a new tab); the cart check strikes out what is already in the cart and flags short quantities.
// @match        https://immaridel.com/*
// @match        https://*.immaridel.com/*
// @match        http://immaridel-s3-web.s3-website.us-east-2.amazonaws.com/*
// @match        http://localhost/*
// @match        http://127.0.0.1/*
// @match        https://www.walmart.com/*
// @match        https://www.kroger.com/*
// @match        https://www.bakers.com/*
// @match        https://www.citymarket.com/*
// @match        https://www.dierbergs.com/*
// @match        https://www.dillons.com/*
// @match        https://www.food4less.com/*
// @match        https://www.food4lessonline.com/*
// @match        https://www.foodsco.com/*
// @match        https://www.fredmeyer.com/*
// @match        https://www.frysfood.com/*
// @match        https://www.harristeeter.com/*
// @match        https://www.kingsoopers.com/*
// @match        https://www.marianos.com/*
// @match        https://www.marianosfresh.com/*
// @match        https://www.metromarket.net/*
// @match        https://www.picknsave.com/*
// @match        https://www.qfc.com/*
// @match        https://www.ralphs.com/*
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
 * On store pages the list lives in a collapsible right-edge sidebar. Click an
 * item to search for it in this tab; ctrl/cmd-click opens a new tab.
 *
 * Store selectors below are best-effort: shop front-ends change without
 * notice, so each lookup has several candidates and a text-based fallback.
 * When a cart cannot be read the panel says so instead of guessing.
 */

(function () {
  "use strict";

  const KEY = "recipes-shopping-list.v1";
  const UI_KEY = "recipes-sl-collapsed.v1";
  const isRecipeSite = /(^|\.)immaridel\.com$/.test(location.hostname)
    || /^immaridel-s3-web\.s3-website\.us-east-2\.amazonaws\.com$/.test(location.hostname)
    || /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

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

  // Sidebar collapse state (UI only, never part of the captured list).
  const loadCollapsed = () => {
    try { return (hasGM ? GM_getValue(UI_KEY, "0") : localStorage.getItem(UI_KEY)) === "1"; }
    catch (e) { return false; }
  };
  const saveCollapsed = (on) => {
    try {
      if (hasGM) GM_setValue(UI_KEY, on ? "1" : "0");
      else localStorage.setItem(UI_KEY, on ? "1" : "0");
    } catch (e) { /* ignore */ }
  };

  /* ---------------------------------------------------------- capture */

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
    b.addEventListener("click", () => {
      const p = captureFromPage();
      b.textContent = p ? `Captured ${p.items.length} items.` : "Nothing to capture on this page.";
      setTimeout(() => (b.textContent = "Send this list to the grocery userscript"), 2500);
    });
    document.body.appendChild(b);
    positionCaptureButton();
  }

  // The button floats just under the Nav Box (dock), so measure the dock and
  // keep the button inside the viewport when the dock grows or resizes.
  function positionCaptureButton() {
    const b = document.getElementById("rsl-capture");
    if (!b) return;
    const dock = document.getElementById("sl-dock");
    if (!dock) {
      b.style.top = "";
      b.style.bottom = "";
      return;
    }
    let top = dock.getBoundingClientRect().bottom + 10;
    const max = window.innerHeight - b.offsetHeight - 8;
    if (top > max) top = Math.max(8, max);
    b.style.top = Math.round(top) + "px";
    b.style.bottom = "auto";
  }

  function watchDock() {
    const dock = document.getElementById("sl-dock");
    if (dock && !dock.__rslRO) {
      dock.__rslRO = true;
      new ResizeObserver(() => requestAnimationFrame(positionCaptureButton)).observe(dock);
    }
  }
  /* ------------------------------------------------------------- stores */

  // Every Kroger Corporate banner runs the same platform: /search?query=… and
  // a cart under /cart (older banners: /cart/cart-summary). Walmart is its own
  // thing (?q=…).
  const krogerLike = (name) => ({
    name,
    searchPath: "/search",
    searchParam: "query",
    // 2025 platform redesign: rows are li[data-qa="cart-page-list-item-N"]
    // with class CartListItem; the old data-test="lineItem" hooks are gone.
    cart: ['[data-qa^="cart-page-list-item"]', '[class*="CartListItem" i]', '[data-test="lineItem"]', ".lineItem", "[data-line-item]", "#cart-line-items li"],
    itemLink: "/p/", // fallback row shape: <li> wrapping a product link
    cartUrl: "/cart",
  });

  const STORES = {
    "www.walmart.com": {
      name: "Walmart",
      searchPath: "/search",
      searchParam: "q",
      // Real cart lines are li[data-cart-item-id]; div[data-item-id] also
      // matches recommendation tiles on search/cart pages → false strikethroughs.
      // The quantity stepper is an independent row anchor: it catches lines
      // that no longer carry data-cart-item-id (the stepper never renders in
      // a "Save for later" tile, so those stay ignored).
      cart: ["li[data-cart-item-id]", "[data-testid*='quantity-stepper' i]", "li[data-item-id]", "#cart-items li"],
      cartUrl: "/cart",
    },
    "www.kroger.com": krogerLike("Kroger"),
    "www.bakers.com": krogerLike("Bakers"),
    "www.citymarket.com": krogerLike("City Market"),
    "www.dierbergs.com": krogerLike("Dierbergs"),
    "www.dillons.com": krogerLike("Dillons"),
    "www.food4less.com": krogerLike("Food 4 Less"),
    "www.food4lessonline.com": krogerLike("Food 4 Less"),
    "www.foodsco.com": krogerLike("Foods Co"),
    "www.fredmeyer.com": krogerLike("Fred Meyer"),
    "www.frysfood.com": krogerLike("Frys"),
    "www.harristeeter.com": krogerLike("Harris Teeter"),
    "www.kingsoopers.com": krogerLike("King Soopers"),
    "www.marianos.com": krogerLike("Mariano's"),
    "www.marianosfresh.com": krogerLike("Mariano's Fresh"),
    "www.metromarket.net": krogerLike("Metro Market"),
    "www.picknsave.com": krogerLike("Pick n Save"),
    "www.qfc.com": krogerLike("QFC"),
    "www.ralphs.com": krogerLike("Ralphs"),
    // Food Lion (foodlion.com) is intentionally absent: different API,
    // cart matching TBD. The dock button opens the site regardless.
  };

  const store = STORES[location.hostname];

  // URL-based search, so one click handler serves both this-tab and new-tab.
  function searchUrl(cfg, text) {
    return `https://${location.hostname}${cfg.searchPath}?${cfg.searchParam}=${encodeURIComponent(text)}`;
  }

  function openSearch(text, newTab) {
    const url = searchUrl(store, text);
    if (newTab) window.open(url, "_blank", "noopener");
    else location.assign(url);
  }

  /* ------------------------------------------------ text matching helpers */

  const STOP = new Set([
    "and", "the", "of", "for", "with", "each", "per", "approx", "pkg", "package", "ct", "count",
    "large", "fresh", "whole", "organic", "natural", "boneless", "skinless", "unsalted", "salted",
  ]);

  // Brands seen in this site's recipes plus common US labels and store-brand
  // markers. Stripped from both sides before scoring so a store-brand swap
  // still matches ("Rosina Italian style frozen meatballs" ≡ "Harris Teeter
  // Store Brand Italian Style Frozen Meatballs"). Conservative: no food words.
  const BRANDS = new Set([
    "mccormick", "rosina", "del", "monte", "veg-all", "hidden", "valley",
    "campbell", "progresso", "oscar", "mayer", "hillshire", "farm", "swanson",
    "pillsbury", "old", "el", "paso", "nestle", "lipton", "kraft", "jimmy",
    "dean", "giant", "betty", "crocker", "heinz", "hormel", "tyson",
    "kellogg", "mills", "idahoan", "ocean", "spray", "knorr", "sargento",
    "tillamook", "cabot", "lunchable", "barilla", "ronzoni", "signature",
    "kroger", "harris", "teeter", "walmart", "publix", "safeway", "meijer",
    "albertsons", "wegmans", "lion", "aldi", "winco", "heb", "dierbergs",
    "dillons", "meyer", "store", "brand", "great", "value",
  ]);

  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9\s/._-]/g, " ").replace(/\s+/g, " ").trim();
  const tokens = (s) => norm(s).split(" ").filter((w) => w && !STOP.has(w));

  function score(listName, cartTitle) {
    // "McCormicks Beef Stew seasoning" vs "McCormick Classic Beef Stew Seasoning
    // Mix": a trailing "s" on one side only must not count against us.
    const tok = (t) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t);
    const strip = (s) => tokens(s).map(tok).filter((w) => w && !BRANDS.has(w));
    let a = new Set(strip(listName));
    if (!a.size) a = new Set(tokens(listName).map(tok)); // brand-only item
    const b = new Set(strip(cartTitle));
    if (!a.size || !b.size) return 0;
    let hits = 0;
    for (const w of a) if (b.has(w)) hits++;
    return hits / Math.min(a.size, b.size);
  }

  /* ------------------------------------------------------------ cart read */

  function readCart() {
    if (!store) return null;
    // Only the cart page has real cart rows. On search/product/home pages the
    // same product markup appears as tiles, which used to be misread as cart
    // lines → random strikethroughs that cleared on refresh.
    if (!location.pathname.startsWith(store.cartUrl)) return null;
    const nodes = [];
    for (const sel of store.cart) {
      const found = [...document.querySelectorAll(sel)].filter((el) => el.offsetParent !== null);
      if (found.length) { nodes.push(...found); break; }
    }
    if (!nodes.length && store.itemLink) {
      // Kroger-family fallback: cart rows are <li>s wrapping a product link.
      nodes.push(...[...document.querySelectorAll("li")].filter(
        (el) => el.offsetParent !== null && el.querySelector(`a[href*="${store.itemLink}"]`)
      ));
    }
    if (!nodes.length) return [];
    return nodes.map((el) => {
      const titleEl =
        el.querySelector('[data-hook="product-title"], .spark-text, a[aria-label], h2, h3, .product-title, [class*="title" i]');
      // The redesigned Kroger/HT cart keeps the count in an <input> inside a
      // wrapper whose data-testid also contains "quantity" — a single
      // querySelector list returns the wrapper first (document order) and its
      // value/text hold no digit, so try input-only selectors first.
      const qtyEl = el.querySelector('input[data-testid*="quantity" i], input[class*="QuantityStepper" i], input[data-hook="item-qty"]')
        || el.querySelector('[data-hook="item-qty"], [class*="qty" i], [name*="quantity" i], [aria-label*="qty" i], [data-test*="qty" i], [data-testid*="qty" i], [data-test*="quantity" i], [data-testid*="quantity" i], select, input[type="number"], input[type="text"]');
      // Numeric-first chain: the qty element's value, then the first number in
      // its text, then the row text ("Quantity: 2" / "Qty: 2"). A matched
      // element with no number (stepper wrappers, icon-only spans) must fall
      // through to the row text instead of silently defaulting to 1.
      const num = (s) => { const m = String(s ?? "").match(/\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : 0; };
      let qty = num(qtyEl?.value);
      let src = qty ? "input" : "";
      if (!qty) { qty = num(qtyEl?.textContent); if (qty) src = "qtyel-text"; }
      if (!qty) { qty = num((el.textContent || "").match(/(?:quantity|qty)[^0-9]*(\d+(?:\.\d+)?)/i)?.[0]); if (qty) src = "row-text"; }
      if (!qty) src = "default";
      const title = (titleEl?.getAttribute("aria-label") || titleEl?.textContent || el.textContent || "").replace(/\s+/g, " ").trim();
      return { title, qty: Math.max(1, Math.round(qty)), src, el };
    });
  }

  /* ------------------------------------------------------------- compare */

  // Count-based check. Pack sizes in titles rarely line up with the recipe's
  // weight math (two 15-oz cans never "cover" 30 oz once a single can reads
  // as 15), so measurement is display-only and the check counts units:
  // want = how many packages the list says to buy (the "N ×" parts of the buy
  // hint), have = cart units of every row that matches. matched → strike it
  // out; short → there but not enough (amber).
  function wantCount(item) {
    let packs = 0;
    const rx = /(\d+(?:\.\d+)?)\s*×/g;
    let m;
    while ((m = rx.exec(String(item.buy || "")))) packs += Math.ceil(parseFloat(m[1]));
    if (packs) return packs;
    if (!norm(item.unit)) {
      // Count items ("2 cans"): need is a plain count.
      const n = parseFloat(String(item.need || "").match(/\d+(?:\.\d+)?/)?.[0]);
      if (n > 0) return Math.ceil(n);
    }
    return 1; // no pack guidance: any quantity in the cart strikes it off
  }

  function compare(list, cart) {
    return list.map((item) => {
      const want = wantCount(item);
      let have = 0;
      for (const c of cart) if (score(item.name, c.title) >= 1.0) have += c.qty;
      if (!have) return { item, status: "missing" };
      if (have >= want) return { item, status: "matched", have };
      return { item, status: "short", have, short: want - have };
    });
  }

  /* ------------------------------------------------------------- panel */

  const CSS = `
#rsl-panel{position:fixed;right:0;bottom:0;z-index:2147483000;width:min(22rem,100vw);
  max-height:85vh;display:flex;flex-direction:column;background:#fff;color:#111;
  border:1px solid #bbb;border-right:none;border-radius:12px 0 0 12px;
  box-shadow:-10px 4px 30px rgba(0,0,0,.22);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;
  transition:transform .22s ease}
#rsl-panel.sl-collapsed{transform:translateX(100%)}
#rsl-arrow{position:absolute;left:-2rem;bottom:1rem;width:2rem;height:2.6rem;padding:0;
  border:1px solid #bbb;border-right:none;border-radius:8px 0 0 8px;background:#fff;color:#333;
  font-size:.9rem;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;
  box-shadow:-6px 3px 14px rgba(0,0,0,.15)}
#rsl-arrow:hover{background:#f2f2f2}
#rsl-body{display:flex;flex-direction:column;min-height:0}
#rsl-panel h2{margin:0;padding:.6rem .8rem;font-size:.8rem;letter-spacing:.06em;text-transform:uppercase;
  color:#555;border-bottom:1px solid #ddd;display:flex;gap:.5rem;align-items:center}
#rsl-panel h2 b{color:#111;letter-spacing:0}
.rsl-spacer{flex:1}
#rsl-panel h2 button{border:1px solid #bbb;border-radius:6px;background:#fff;font:inherit;
  font-size:.72rem;padding:.15rem .5rem;cursor:pointer;text-transform:none;letter-spacing:0}
#rsl-panel h2 button:hover{background:#f2f2f2}
#rsl-panel ol{list-style:none;margin:0;padding:.2rem 0;overflow:auto}
#rsl-panel li{display:flex;gap:.5rem;align-items:baseline;padding:.35rem .8rem;border-bottom:1px solid #eee;cursor:pointer}
#rsl-panel li:last-child{border-bottom:none}
#rsl-panel li:hover{background:#f6f8fa}
.rsl-name{flex:1}
#rsl-panel li:hover .rsl-name{text-decoration:underline}
.rsl-need{color:#666;font-size:.85em;white-space:nowrap}
.rsl-flag{font-size:.75em;white-space:nowrap}
.rsl-matched .rsl-name{text-decoration:line-through;color:#777}
.rsl-matched .rsl-flag{color:#1a7f37}
.rsl-short{background:#fff8e6}
.rsl-short .rsl-flag{color:#9a6700}
.rsl-foot{padding:.5rem .8rem;border-top:1px solid #ddd;color:#555;font-size:.78rem}
#rsl-capture{position:fixed;right:.75rem;bottom:1rem;z-index:39;padding:.5rem .85rem;
  border:1px solid currentColor;border-radius:8px;background:var(--surface);color:var(--accent);
  font:inherit;font-size:.85rem;cursor:pointer;animation:dock-pulse 2.8s ease-in-out infinite}
#rsl-capture:hover{background:var(--hover)}
@media print{#rsl-capture{display:none!important}}
`;

  function injectCss() {
    if (document.getElementById("rsl-css")) return;
    const s = document.createElement("style");
    s.id = "rsl-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  const fmt = (n) => (n >= 10 ? String(Math.round(n)) : String(Math.round(n * 4) / 4));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" }[c]}`);
  const when = (ms) => {
    const mins = Math.round((Date.now() - ms) / 60000);
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    return hrs < 48 ? `${hrs} h ago` : new Date(ms).toLocaleDateString();
  };

  function render() {
    const body = document.getElementById("rsl-body");
    if (!body) return;
    const payload = load();
    if (!payload || !payload.items?.length) {
      body.innerHTML = `<h2>Grocery list <span class="rsl-spacer"></span></h2>
        <div class="rsl-foot">Nothing captured yet. On the recipe site, open the Shopping List and press
        the floating “Send this list to the grocery userscript” button under the Nav Box.</div>`;
      return;
    }
    const cart = readCart() || [];
    const rows = compare(payload.items, cart);
    const done = rows.filter((r) => r.status === "matched").length;
    body.innerHTML =
      `<h2>Grocery list <b>${done}/${rows.length}</b><span class="rsl-spacer"></span>
         <button type="button" data-rsl="cart">Check cart</button></h2>
       <ol>${rows
         .map((r, i) => {
           const flag =
             r.status === "matched" ? '<span class="rsl-flag">in cart</span>'
             : r.status === "short" ? `<span class="rsl-flag">short ${fmt(r.short)}</span>`
             : "";
           const need = r.item.buy || [r.item.need, r.item.unit].filter(Boolean).join(" ");
           return `<li class="rsl-${r.status}" data-i="${i}"
             title="Search ${esc(store.name)} for this item. Ctrl/cmd-click opens a new tab.">
             <span class="rsl-name">${esc(r.item.name)}</span>
             <span class="rsl-need">${esc(need)}</span>${flag}
           </li>`;
         })
         .join("")}</ol>
       <div class="rsl-foot">${cart.length ? `Cart: ${cart.length} line${cart.length === 1 ? "" : "s"} read.` : "Cart not read (open the cart, then Check cart)."} Captured ${when(payload.at)}${hasGM ? "" : " — GM storage unavailable, list is this-site only."}</div>`;

    body.querySelectorAll("[data-i]").forEach((li) =>
      li.addEventListener("click", (e) => {
        const it = payload.items[+li.dataset.i];
        openSearch(it.name, e.ctrlKey || e.metaKey);
      })
    );
    body.querySelector('[data-rsl="cart"]')?.addEventListener("click", render);
  }

  /* -------------------------------------------------------------- boot */

  function toggleSidebar() {
    const panel = document.getElementById("rsl-panel");
    if (!panel) return mountPanel();
    const collapsed = panel.classList.toggle("sl-collapsed");
    saveCollapsed(collapsed);
    const arrow = panel.querySelector("#rsl-arrow");
    if (arrow) {
      arrow.textContent = collapsed ? "◀" : "▶";
      arrow.title = collapsed ? "Show grocery list" : "Hide grocery list";
      arrow.setAttribute("aria-expanded", String(!collapsed));
    }
    if (!collapsed) render();
  }

  function clearSaved() {
    if (hasGM) GM_setValue(KEY, "");
    try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    if (document.getElementById("rsl-panel")) render();
  }

  function mountPanel() {
    injectCss();
    if (document.getElementById("rsl-panel")) return;
    const collapsed = loadCollapsed();
    const panel = document.createElement("div");
    panel.id = "rsl-panel";
    if (collapsed) panel.classList.add("sl-collapsed");
    panel.innerHTML =
      `<button type="button" id="rsl-arrow" aria-expanded="${!collapsed}"
         title="${collapsed ? "Show grocery list" : "Hide grocery list"}">${collapsed ? "◀" : "▶"}</button>
       <div id="rsl-body"></div>`;
    document.body.appendChild(panel);
    panel.querySelector("#rsl-arrow").addEventListener("click", toggleSidebar);
    render();
    clearTimeout(mountPanel.t);
    mountPanel.t = setTimeout(render, 4000); // cart may load after first paint
  }

  if (isRecipeSite) {
    injectCss();
    addCaptureButton();
    watchDock();
    window.addEventListener("resize", positionCaptureButton);
    new MutationObserver(() => {
      if (!document.getElementById("sl-data") && !document.querySelector("[data-sl-name]")) {
        document.getElementById("rsl-capture")?.remove();
        return;
      }
      addCaptureButton();
      watchDock();
      positionCaptureButton();
    }).observe(document.body, { childList: true, subtree: true });
  } else if (store) {
    mountPanel();
  }

  if (hasGM) {
    if (isRecipeSite)
      GM_registerMenuCommand("Capture the list on this page", () => captureFromPage());
    if (store)
      GM_registerMenuCommand("Show / hide grocery sidebar", toggleSidebar);
    // Diagnostic for "the button/sidebar never appears": if this menu entry is
    // missing, Tampermonkey is not running the script at all (check the TM
    // icon; in Chrome/Edge MV3 also extensions → Developer mode → Allow user
    // scripts, and the script's site-access permission).
    GM_registerMenuCommand("Script status", () => {
      const p = load();
      const ver = typeof GM_info !== "undefined" && GM_info.script ? GM_info.script.version : "?";
      alert(
        "Recipe Shopping List v" + ver + "\n"
        + "page: " + location.href + "\n"
        + "recipe site: " + (isRecipeSite ? "yes" : "no") + "\n"
        + "store sidebar: " + (store ? store.name : "no") + "\n"
        + "capture button: " + (document.getElementById("rsl-capture") ? "yes" : "not on this page") + "\n"
        + "saved list: " + (p ? p.items.length + " items" : "none")
      );
    });
    // Diagnostic for "the cart check reads the wrong quantity / misses an
    // item": dumps every cart row as the script sees it (qty + where the
    // number came from + title) plus, per unmatched list item, the best
    // cart row and score. Copied to the clipboard when GM_setClipboard
    // exists, so it can be pasted back instead of retyped.
    GM_registerMenuCommand("Cart diagnostic", () => {
      const L = ["page " + location.href];
      if (!store) L.push("no store sidebar on this page");
      for (const [i, sel] of (store?.cart || []).entries()) {
        const n = [...document.querySelectorAll(sel)].filter((el) => el.offsetParent !== null).length;
        if (n) L.push("selector[" + i + "] " + sel + ": " + n + " visible rows");
      }
      const cart = readCart();
      const p = load();
      if (!cart) L.push("readCart: null (not on " + (store ? store.cartUrl : "?") + "?)");
      else {
        L.push("cart rows: " + cart.length);
        for (const c of cart.slice(0, 30)) L.push("  qty=" + c.qty + " (" + c.src + ") | " + c.title.slice(0, 70));
        if (p) {
          for (const r of compare(p.items, cart)) {
            if (r.status === "matched") continue;
            let best = 0;
            let bt = "";
            for (const c of cart) {
              const s = score(r.item.name, c.title);
              if (s > best) { best = s; bt = c.title.slice(0, 70); }
            }
            L.push("  " + r.status + " " + r.item.name + " best=" + best.toFixed(2) + " | " + bt);
          }
        }
      }
      // DOM probe: what does this cart actually look like? Runs even when
      // rows were found, so title/qty parsing can be checked against real
      // markup too.
      const probe = (sel) => { try { return document.querySelectorAll(sel).length; } catch (e) { return "ERR"; } };
      L.push("probe: li=" + probe("li") + " tr=" + probe("tr") + " role=listitem=" + probe("[role='listitem']")
        + " iframe=" + probe("iframe")
        + " pd-link=" + probe("a[href*='/pd/']") + " product-link=" + probe("a[href*='product' i]"));
      const tally = {};
      for (const el of document.querySelectorAll("[data-test],[data-testid]")) {
        const v = (el.getAttribute("data-test") || el.getAttribute("data-testid") || "?").slice(0, 40);
        tally[v] = (tally[v] || 0) + 1;
      }
      const top = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 25);
      L.push("data-test: " + (top.map(([k, n]) => k + "=" + n).join(", ") || "none"));
      // Prefer cart-specific hooks over generic product links: footer nav links
      // also contain "product" in their href and are never cart rows.
      const cands = [
        '[data-test*="cart-page" i]',
        '[data-testid*="cart-page-item" i]',
        '[data-testid*="cart" i]',
        '[class*="QuantityStepper" i]',
        'a[href*="/pd/"]',
        "a[href*='product' i]:not([class*='footer' i])",
      ];
      let row = null, from = "none";
      for (const c of cands) {
        const e = document.querySelector(c);
        if (e) { from = c; row = e.closest("li, tr, [role='listitem']") || e; break; }
      }
      if (row) {
        L.push("row-candidate (" + from + ") <" + row.tagName.toLowerCase() + " class=" + String(row.className).slice(0, 50) + ">: "
          + row.outerHTML.replace(/\s+/g, " ").slice(0, 900));
      } else {
        L.push("skeleton: " + [...document.body.children].slice(0, 15).map((c) => c.tagName.toLowerCase() + (c.id ? "#" + c.id : "")).join(" "));
      }
      const txt = L.join("\n");
      const copied = typeof GM_setClipboard === "function";
      if (copied) GM_setClipboard(txt);
      alert("Cart diagnostic" + (copied ? " copied to clipboard — paste it back.\n\n" : ":\n\n") + txt);
    });
    GM_registerMenuCommand("Clear the saved grocery list", clearSaved);
  }
})();
