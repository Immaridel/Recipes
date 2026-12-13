// Core site logic: fetch + markdown rendering, hash routing, full-text
// search over every recipe, theme switching, and the mobile nav drawer.
// Navigation tree building lives in help-navigation.js.

import { parseReadme, buildNav, setActiveNav, CHEVRON, starIcon } from "./help-navigation.js";
import {
  indexIngredientNames,
  ruleFor,
} from "./ingredients.js";
import { createIngredientSections } from "./ingredient-dom.js";
import { loadList, saveList, addItem, removeItem, hasItem } from "./shopping.js";
import { renderShoppingPage, refreshShopping, unmountDock } from "./shopping-view.js";

const HOME = "README.md";
const SHOPPING = "Shopping-List"; // reserved route, not a .md file

const $ = (sel) => document.querySelector(sel);
const sidebar = $("#sidebar");
const content = $("#content");
const esc = (s) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ------------------------------------------------------------------ fetch */

const cache = new Map();
function getText(url) {
  let p = cache.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${r.status} while loading ${url}`);
      return r.text();
    });
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p;
}

/* --------------------------------------------------------------- markdown */

let baseUrl = ""; // directory of the page being rendered, for relative links

function toHashLink(href) {
  if (/^(https?:|mailto:|#)/i.test(href)) return href;
  return "#/" + encodeURI(baseUrl + href.replace(/^\.\//, ""));
}

function inlineMd(text) {
  let s = esc(text);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t, href) => `<a href="${toHashLink(href)}">${t}</a>`);
  return s;
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  const listStack = [];
  let para = [];

  const closePara = () => {
    if (!para.length) return;
    const cls = /^source\s*:/i.test(para[0]) ? ' class="source"' : "";
    out.push(`<p${cls}>${para.map(inlineMd).join("<br>")}</p>`);
    para = [];
  };
  const closeLists = () => {
    while (listStack.length) out.push(`</${listStack.pop().tag}>`);
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) {
      closePara();
      closeLists();
      i++;
    } else if (/^ {0,3}```/.test(line)) {
      closePara();
      closeLists();
      const body = [];
      i++;
      while (i < lines.length && !/^ {0,3}```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
    } else if ((m = line.match(/^(#{1,6})\s+(.+?)\s*#*$/))) {
      closePara();
      closeLists();
      out.push(`<h${m[1].length}>${inlineMd(m[2])}</h${m[1].length}>`);
      i++;
    } else if (/^ {0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      closePara();
      closeLists();
      out.push("<hr>");
      i++;
    } else if (
      /^ {0,3}\|/.test(line) &&
      i + 1 < lines.length &&
      /^ {0,3}\|?[\s:|-]*-[\s:|-]*$/.test(lines[i + 1])
    ) {
      closePara();
      closeLists();
      const rows = [line];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
      let t = "<table><thead><tr>" + cells(rows[0]).map((c) => `<th>${inlineMd(c)}</th>`).join("") + "</tr></thead><tbody>";
      for (let k = 1; k < rows.length; k++)
        t += "<tr>" + cells(rows[k]).map((c) => `<td>${inlineMd(c)}</td>`).join("") + "</tr>";
      out.push(t + "</tbody></table>");
    } else if ((m = line.match(/^ {0,3}>\s?(.*)/))) {
      closePara();
      closeLists();
      const quote = [m[1]];
      i++;
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) quote.push(lines[i++].replace(/^ {0,3}>\s?/, ""));
      out.push(`<blockquote>${quote.map(inlineMd).join("<br>")}</blockquote>`);
    } else if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/))) {
      closePara();
      const indent = m[1].replace(/\t/g, "  ").length;
      const tag = /^\d/.test(m[2]) ? "ol" : "ul";
      while (listStack.length && listStack.at(-1).indent > indent) out.push(`</${listStack.pop().tag}>`);
      if (!listStack.length || listStack.at(-1).indent < indent) {
        out.push(`<${tag}>`);
        listStack.push({ indent, tag });
      }
      out.push(`<li>${inlineMd(m[3])}</li>`);
      i++;
    } else {
      para.push(line);
      i++;
    }
  }
  closePara();
  closeLists();
  return out.join("\n");
}

/* ---------------------------------------------------------------- routing */

function currentPath() {
  const raw = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  return raw || HOME;
}

async function showPage(path) {
  if (path === SHOPPING) return showShoppingList();
  unmountDock(); // the shopping-list dock belongs to that page alone
  if (path === HOME) {
    document.title = "Cameron Family Recipes";
    content.innerHTML =
      `<div class="hero fade">
         <h1>Cameron Family Recipes</h1>
         <span class="crest-wrap"><img class="crest" src="assets/Cameron-Family-Crest-mono.webp"
              alt="Cameron family crest" width="500" height="500"></span>
       </div>`;
    setActiveNav(sidebar, path);
    return;
  }
  baseUrl = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
  try {
    const md = await getText(path);
    content.innerHTML = `<article class="prose fade">${renderMarkdown(md)}</article>`;
    const entry = entries.get(path);
    const title = entry ? entry.title : (md.match(/^#\s+(.+)$/m)?.[1] ?? path);
    document.title = `${title} — Cameron Family Recipes`;
    const article = content.querySelector("article");
    if (entry) article?.append(favMark(path), listMark(path));
    // one controller per render: batch scaling never carries across pages
    sections = createIngredientSections(article, () => prefs.rules);
    sections.apply();
  } catch {
    content.innerHTML =
      `<article class="prose fade"><h1>Not found</h1>` +
      `<p>Could not load <code>${esc(path)}</code>. <a href="#/">Return home</a>.</p></article>`;
  }
  setActiveNav(sidebar, path);
}

/* ----------------------------------------------------------------- search */

let entries = new Map(); // path → {title, crumbs}
const docs = new Map(); // path → lowercased file text
const ingredientVocab = new Map(); // lowercased name → { name, recipes }
let indexedCount = 0;
let indexedTotal = 0;

function snippet(text, terms) {
  const clean = text.replace(/\s+/g, " ");
  const lower = clean.toLowerCase();
  let pos = -1;
  for (const t of terms) {
    const p = lower.indexOf(t);
    if (p >= 0 && (pos < 0 || p < pos)) pos = p;
  }
  const start = Math.max(0, pos < 0 ? 0 : pos - 60);
  const end = Math.min(clean.length, start + 170);
  let s = (start > 0 ? "…" : "") + clean.slice(start, end) + (end < clean.length ? "…" : "");
  s = esc(s);
  for (const t of terms) {
    const re = new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
    s = s.replace(re, "<mark>$1</mark>");
  }
  return s;
}

function search(q) {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const results = [];
  for (const [path, entry] of entries) {
    let score = 0;
    let ok = true;
    const title = entry.title.toLowerCase();
    const text = docs.get(path);
    for (const t of terms) {
      if (title.includes(t)) score += 4;
      else if (text && text.includes(t)) score += 1;
      else { ok = false; break; }
    }
    if (ok) results.push({ path, entry, score, text });
  }
  results.sort((a, b) => b.score - a.score || a.entry.title.localeCompare(b.entry.title));
  return results;
}

async function buildIndex(paths) {
  indexedTotal = paths.length;
  const queue = [...paths];
  const workers = Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const path = queue.shift();
      try {
        const raw = await getText(path);
        docs.set(path, raw.toLowerCase());
        indexIngredientNames(raw, ingredientVocab);
      } catch { /* missing files are simply not searchable */ }
      indexedCount++;
      updateSearchStatus();
    }
  });
  await Promise.all(workers);
}

/* search UI ------------------------------------------------------------ */

const searchInput = $("#search-input");
const resultsBox = $("#search-results");
const searchScrim = $("#search-scrim");
const resultList = $("#sr-list");
const statusBox = $("#sr-status");
const rxEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function highlightCrumbs(crumbs) {
  return crumbs.map(esc).join(" › ");
}

function updateSearchStatus() {
  if (resultsBox.hidden) return;
  const q = searchInput.value.trim();
  if (!q) return;
  statusBox.textContent =
    docs.size < indexedTotal
      ? `Full-text index: ${docs.size} of ${indexedTotal} recipes…`
      : "";
}

function renderResults() {
  const q = searchInput.value;
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) {
    closeSearch();
    return;
  }
  const hits = search(q);
  resultList.replaceChildren(
    ...hits.slice(0, 25).map((h) => {
      const a = document.createElement("a");
      a.className = "sr-item";
      a.href = "#/" + encodeURI(h.path);
      const title = esc(h.entry.title).replace(
        new RegExp(`(${terms.map(rxEsc).join("|")})`, "gi"), "<mark>$1</mark>");
      const body = h.text
        ? snippet(h.text.replace(/\s+/g, " ").trim(), terms)
        : esc(h.text ?? "");
      a.innerHTML =
        `<span class="sr-title">${title}</span>` +
        `<span class="sr-crumbs">${highlightCrumbs(h.entry.crumbs)}</span>` +
        `<span class="sr-snippet">${body}</span>`;
      return a;
    })
  );
  if (!hits.length) {
    resultList.innerHTML = `<p class="sr-empty">No recipes match “${esc(q.trim())}”.</p>`;
  }
  statusBox.textContent =
    docs.size < indexedTotal ? `Full-text index: ${docs.size} of ${indexedTotal} recipes…` : "";
  resultsBox.hidden = false;
  searchInput.setAttribute("aria-expanded", "true");
}

function closeSearch() {
  resultsBox.hidden = true;
  searchInput.setAttribute("aria-expanded", "false");
  document.body.classList.remove("search-open");
  searchScrim.hidden = true;
}

function wireSearch() {
  let timer = 0;
  // On small screens focusing the field turns it into a full-width panel
  // above a dimmed page so the results get real width.
  const mobile = window.matchMedia("(max-width: 920px)");
  const setOverlay = (on) => {
    document.body.classList.toggle("search-open", on);
    searchScrim.hidden = !on;
  };
  mobile.addEventListener("change", (e) => {
    if (!e.matches) setOverlay(false);
  });
  searchInput.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(renderResults, 120);
  });
  searchInput.addEventListener("focus", () => {
    if (mobile.matches) setOverlay(true);
    if (searchInput.value.trim()) renderResults();
  });
  searchInput.addEventListener("keydown", (e) => {
    const items = [...resultList.querySelectorAll(".sr-item")];
    const sel = resultList.querySelector(".sr-item.sel");
    if (e.key === "Escape") {
      closeSearch();
      searchInput.blur();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const idx = items.indexOf(sel);
      const next = e.key === "ArrowDown" ? items[idx + 1] || items[0] : items[idx - 1] || items.at(-1);
      sel?.classList.remove("sel");
      next?.classList.add("sel");
      next?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      const target = sel || items[0];
      if (target) {
        location.hash = new URL(target.href).hash;
        closeSearch();
      }
    }
  });
  // On touch, focusing first repositions the panel (search-open), so the
  // synthesized click can land outside `.search`; only treat the press as
  // "outside" when the pointerdown started there.
  let downInSearch = false;
  document.addEventListener("pointerdown", (e) => {
    downInSearch = !!e.target.closest(".search");
  }, true);
  document.addEventListener("click", (e) => {
    if (e.target.closest(".search") || downInSearch) return;
    closeSearch();
    if (mobile.matches) searchInput.blur();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !e.target.closest("input, textarea, select, a, button")) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });
}

/* ------------------------------------------------------------------ theme */

const PREFS_COOKIE = "recipes-prefs";
const CONSENT_KEY = "recipes-consent";
const LEGACY_THEME_KEY = "recipes-theme";
const MODES = ["auto", "light", "dark"];
const LIGHT_THEMES = [
  { id: "linen", name: "Linen (warm cream)" },
  { id: "paper", name: "Paper (cool grey)" },
  { id: "sky", name: "Sky (blue)" },
  { id: "sage", name: "Sage (green)" },
  { id: "lilac", name: "Lilac (purple)" },
];
const DARK_THEMES = [
  { id: "slate", name: "Slate Night (purple/cyan)" },
  { id: "ember", name: "Ember (warm brown)" },
  { id: "midnight", name: "Midnight (navy)" },
  { id: "forest", name: "Forest (green)" },
  { id: "mono", name: "Mono (true black)" },
];
const DEFAULTS = { mode: "auto", light: "linen", dark: "slate", favorites: [], favCollapsed: [], rules: [] };

const paletteMenu = $("#palette-menu");
const MODE_LABEL = { auto: "Automatic", light: "Light", dark: "Dark" };

const readCookie = (name) => {
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
};

function loadPrefs() {
  const p = { ...DEFAULTS };
  const raw = readCookie(PREFS_COOKIE);
  if (raw) {
    try { Object.assign(p, JSON.parse(raw)); } catch { /* corrupt cookie: defaults */ }
  } else {
    const legacy = localStorage.getItem(LEGACY_THEME_KEY); // pre-cookie setting
    if (MODES.includes(legacy)) p.mode = legacy;
  }
  if (!MODES.includes(p.mode)) p.mode = DEFAULTS.mode;
  if (!LIGHT_THEMES.some((t) => t.id === p.light)) p.light = DEFAULTS.light;
  if (!DARK_THEMES.some((t) => t.id === p.dark)) p.dark = DEFAULTS.dark;
  p.favorites = Array.isArray(p.favorites) ? p.favorites.filter((s) => typeof s === "string") : [];
  p.favCollapsed = Array.isArray(p.favCollapsed) ? p.favCollapsed.filter((s) => typeof s === "string") : [];
  p.rules = Array.isArray(p.rules)
    ? p.rules
        .filter((r) => r && typeof r.name === "string" && r.name.trim())
        .map((r) => {
          const name = r.name.trim().slice(0, 80);
          const v = Number(r.factor);
          const factor = Number.isFinite(v) && v > 0 && v <= 100 ? v : 0.5;
          return r.exclude
            ? { name, exclude: true }
            : { name, mode: ["half", "double", "custom"].includes(r.mode) ? r.mode : "half", factor };
        })
    : [];
  return p;
}

let prefs = loadPrefs();

// An existing prefs cookie implies consent; otherwise the stored answer to
// the banner decides. "denied" means keep everything in memory for now.
const consent = () =>
  localStorage.getItem(CONSENT_KEY) || (readCookie(PREFS_COOKIE) ? "allowed" : null);

function savePrefs() {
  if (consent() === "denied") return;
  document.cookie =
    `${PREFS_COOKIE}=${encodeURIComponent(JSON.stringify(prefs))}` +
    "; path=/; max-age=31536000; SameSite=Lax";
}

const CONSENT_TEXT = {
  denied:
    "Cookies declined — theme and favorites apply to this visit only. Your shopping list is still saved in this browser.",
  allowed:
    "Cookies save your theme and favorites for your next visit. Shopping lists live in this browser, never in the cookie.",
};

// Reflects the current consent in the palette menu's note row, letting the
// user flip it either way. Hidden while the banner is still awaiting an answer.
function syncConsentNote() {
  const state = consent();
  const note = $("#pm-note");
  note.hidden = !state;
  if (!state) return;
  $("#pm-note-text").textContent = CONSENT_TEXT[state];
  $("#pm-consent").textContent = state === "denied" ? "Accept cookies" : "Clear cookie";
}

function flipConsent() {
  if (consent() === "denied") {
    localStorage.setItem(CONSENT_KEY, "allowed");
    localStorage.removeItem(LEGACY_THEME_KEY);
    savePrefs();
    syncConsentNote();
  } else {
    openClearConfirm(true); // destructive: confirm first (see clear-cookie dialog)
  }
}

const darkMq = matchMedia("(prefers-color-scheme: dark)");
darkMq.addEventListener("change", () => {
  if (prefs.mode === "auto") applyTheme();
});

function applyTheme() {
  const isDark = prefs.mode === "dark" || (prefs.mode === "auto" && darkMq.matches);
  document.documentElement.dataset.palette = isDark ? prefs.dark : prefs.light;
  syncThemeOpts();
  for (const r of paletteMenu.querySelectorAll("input")) {
    r.checked = r.value === prefs[r.name];
  }
}

function buildPaletteMenu() {
  const group = (title, key, themes) =>
    `<div class="pm-group"><div class="pm-title">${title}</div>` +
    themes.map((t) =>
      `<label class="pm-item">
         <input type="radio" name="${key}" value="${t.id}">
         <span class="pm-name">${t.name}</span>
         <span class="pm-swatches" data-palette="${t.id}" aria-hidden="true"><i></i><i></i><i></i></span>
       </label>`).join("") +
    "</div>";
  paletteMenu.innerHTML =
    group("When toggled to light", "light", LIGHT_THEMES) +
    group("When toggled to dark", "dark", DARK_THEMES) +
    '<div class="pm-note" id="pm-note" hidden>' +
      '<span id="pm-note-text"></span>' +
      '<button type="button" class="cb-btn" id="pm-consent"></button>' +
    "</div>";
  paletteMenu.addEventListener("change", (e) => {
    if (e.target.name !== "light" && e.target.name !== "dark") return;
    prefs[e.target.name] = e.target.value;
    savePrefs();
    applyTheme();
  });
}

// The theme toggle lives inside Site Preferences (Theme section) as three
// explicit choices instead of a cycling icon button.
function buildThemeOpts() {
  $("#theme-opts").innerHTML = MODES
    .map(
      (m) =>
        `<button type="button" class="theme-opt" data-mode="${m}" aria-pressed="false">${MODE_LABEL[m]}</button>`,
    )
    .join("");
}

function syncThemeOpts() {
  for (const b of $("#theme-opts").querySelectorAll(".theme-opt"))
    b.setAttribute("aria-pressed", String(b.dataset.mode === prefs.mode));
  $("#sp-theme-cur").textContent = MODE_LABEL[prefs.mode];
}

function wireTheme() {
  $("#theme-opts").addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]");
    if (!b) return;
    prefs.mode = b.dataset.mode;
    savePrefs();
    applyTheme();
  });
}

/* --------------------------------------------------------------- favorites */

const favBtn = $("#fav-btn");
const favMenu = $("#fav-menu");

// Cross-close hooks, assigned by each menu's wire function.
let closeSitePrefs = () => {};
let closeFavMenu = () => {};

const isFav = (path) => prefs.favorites.includes(path);

function updateFavButton() {
  favBtn.innerHTML = starIcon(prefs.favorites.length > 0);
}

function toggleFav(path) {
  prefs.favorites = isFav(path)
    ? prefs.favorites.filter((p) => p !== path)
    : [...prefs.favorites, path];
  savePrefs();
  updateFavButton();
  syncNavStars();
  if (!favMenu.hidden) renderFavMenu();
}

// Star shown in the top-right corner of every recipe page.
function favMark(path) {
  const b = document.createElement("button");
  b.type = "button";
  const paint = () => {
    const on = isFav(path);
    b.className = "fav-mark" + (on ? " on" : "");
    b.innerHTML = starIcon(on);
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", on ? "Remove from favorites" : "Add to favorites");
    b.title = on ? "Remove from favorites" : "Add to favorites";
  };
  paint();
  b.addEventListener("click", () => {
    toggleFav(path);
    paint();
  });
  return b;
}

// Stars in the sidebar recipe rows mirror the favorites list.
function syncNavStars() {
  for (const b of sidebar.querySelectorAll(".nav-star")) {
    const on = isFav(b.dataset.path);
    b.classList.toggle("on", on);
    b.innerHTML = starIcon(on);
    b.setAttribute("aria-pressed", String(on));
  }
}

function wireNavStars() {
  sidebar.addEventListener("click", (e) => {
    const star = e.target.closest(".nav-star");
    if (star) toggleFav(star.dataset.path);
  });
}

// Favorites grouped by nav category (crumbs minus the book), README order.
function favGroups() {
  const wanted = new Set(prefs.favorites.filter((p) => entries.has(p)));
  const groups = new Map();
  for (const [path, entry] of entries) {
    if (!wanted.has(path)) continue;
    const key = entry.crumbs.join("\u203a");
    if (!groups.has(key))
      groups.set(key, {
        name: entry.crumbs.slice(1).join(" › ") || entry.crumbs[0],
        items: [],
      });
    groups.get(key).items.push({ title: entry.title, path });
  }
  return groups;
}

const favAllLabel = (keys) =>
  keys.length && keys.every((k) => prefs.favCollapsed.includes(k))
    ? "Expand all"
    : "Collapse all";

function renderFavMenu() {
  const groups = favGroups();
  const keys = [...groups.keys()];
  if (!keys.length) {
    favMenu.innerHTML =
      '<p class="fav-empty">No favorites yet. Open a recipe and select the star in its top-right corner.</p>';
    return;
  }
  favMenu.innerHTML =
    '<div class="fav-head"><span class="fav-title">Favorites</span>' +
    `<button type="button" class="cb-btn fav-all" data-all>${favAllLabel(keys)}</button></div>` +
    keys
      .map((key) => {
        const g = groups.get(key);
        const open = !prefs.favCollapsed.includes(key);
        return (
          `<div class="fav-group">` +
          `<button type="button" class="fav-ghead" data-key="${esc(key)}" aria-expanded="${open}">` +
          `${CHEVRON}<span class="fav-gtitle">${esc(g.name)}</span>` +
          `<span class="fav-count">${g.items.length}</span></button>` +
          `<div class="fav-items">` +
          g.items
            .map((it) => `<a class="fav-item" href="#/${encodeURI(it.path)}">${esc(it.title)}</a>`)
            .join("") +
          "</div></div>"
        );
      })
      .join("");
}

function wireFavMenu() {
  const open = (on) => {
    favMenu.hidden = !on;
    favBtn.setAttribute("aria-expanded", String(on));
    if (on) {
      renderFavMenu();
      closeSitePrefs(); // topbar dropdowns are mutually exclusive
    }
  };
  closeFavMenu = () => open(false);
  favBtn.addEventListener("click", () => open(favMenu.hidden));
  favMenu.addEventListener("click", (e) => {
    if (e.target.closest(".fav-item")) return open(false);
    if (e.target.closest("[data-all]")) {
      const keys = [...favGroups().keys()];
      const collapse = !keys.every((k) => prefs.favCollapsed.includes(k));
      prefs.favCollapsed = collapse ? keys : [];
      savePrefs();
      // toggle in place: re-rendering would detach the clicked button and
      // the document click handler would then treat it as an outside click
      favMenu.querySelectorAll(".fav-ghead").forEach((h) => h.setAttribute("aria-expanded", String(!collapse)));
      e.target.closest("[data-all]").textContent = favAllLabel(keys);
      return;
    }
    const head = e.target.closest(".fav-ghead");
    if (head) {
      const key = head.dataset.key;
      const was = prefs.favCollapsed.indexOf(key);
      if (was >= 0) prefs.favCollapsed.splice(was, 1);
      else prefs.favCollapsed.push(key);
      savePrefs();
      head.setAttribute("aria-expanded", String(was >= 0));
      const all = favMenu.querySelector(".fav-all");
      if (all) all.textContent = favAllLabel([...favGroups().keys()]);
    }
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#fav-wrap")) open(false);
  });
  window.addEventListener("hashchange", () => open(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !favMenu.hidden) {
      open(false);
      favBtn.focus();
    }
  });
  updateFavButton();
}

/* -------------------------------------------------- clear-cookie confirm */

let openClearConfirm = () => {};

function wireClearConfirm() {
  const m = $("#confirm-clear");
  const show = (on) => {
    m.hidden = !on;
    if (on) $("#confirm-clear-cancel").focus();
  };
  openClearConfirm = show;
  $("#confirm-clear-cancel").addEventListener("click", () => show(false));
  m.addEventListener("click", (e) => {
    if (e.target === m) show(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !m.hidden) show(false);
  });
  $("#confirm-clear-ok").addEventListener("click", () => {
    show(false);
    localStorage.setItem(CONSENT_KEY, "denied");
    localStorage.removeItem(LEGACY_THEME_KEY);
    document.cookie = `${PREFS_COOKIE}=; path=/; max-age=0`;
    syncConsentNote();
  });
}

/* ------------------------------------------------------------ cookie notice */

function wireCookieBanner() {
  const banner = $("#cookie-banner");
  if (consent()) return; // allowed (cookie exists or button pressed) or denied
  banner.hidden = false;
  const answer = (yes) => {
    localStorage.setItem(CONSENT_KEY, yes ? "allowed" : "denied");
    localStorage.removeItem(LEGACY_THEME_KEY);
    if (yes) savePrefs();
    banner.hidden = true;
    syncConsentNote();
  };
  $("#cookie-allow").addEventListener("click", () => answer(true));
  $("#cookie-deny").addEventListener("click", () => answer(false));
}

/* ------------------------------------------------------------ mobile menu */

function wireMenu() {
  const open = (on) => {
    document.body.classList.toggle("nav-open", on);
    $("#menu-btn").setAttribute("aria-expanded", String(on));
  };
  $("#menu-btn").addEventListener("click", () =>
    open(!document.body.classList.contains("nav-open")));
  $("#backdrop").addEventListener("click", () => open(false));
  sidebar.addEventListener("click", (e) => {
    if (e.target.closest(".nav-link")) open(false);
  });
  window.addEventListener("hashchange", () => open(false));
}

/* ------------------------------------------- ingredient rules & batch scaling */

const prefsBtn = $("#prefs-btn");
const prefsMenu = $("#prefs-menu");

// The scaling itself lives in ingredient-dom.js so the shopping-list cards
// share it; a page keeps one controller per rendered article.
let sections = null;
const applyIngredientTransforms = () => sections?.apply();

/* ----------------------------------------------------------- shopping list */

let list = loadList(); // { path, batch } entries in localStorage, see shopping.js
const listBtn = $("#sl-btn");
const listCount = $("#sl-count");

function renderListCount() {
  listCount.textContent = String(list.length);
  listCount.hidden = list.length === 0;
  listBtn.title =
    (list.length
      ? `Shopping List: ${list.length} recipe${list.length === 1 ? "" : "s"}`
      : "Shopping List") + " — merged amounts and where to buy them";
}

function setInList(path, on) {
  list = on ? addItem(list, path) : removeItem(list, path);
  saveList(list);
  renderListCount();
}

const CART_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 7h13l-1.1 11.2a1.7 1.7 0 0 1-1.7 1.5H8.3a1.7 1.7 0 0 1-1.7-1.5Z"/><path d="M8.8 9.4V6.6a3.2 3.2 0 0 1 6.4 0v2.8"/></svg>';

// Plainly labeled toggle on every recipe page, beside the favorite star.
function listMark(path) {
  const b = document.createElement("button");
  b.type = "button";
  const paint = () => {
    const on = hasItem(list, path);
    b.className = "list-mark" + (on ? " on" : "");
    b.innerHTML = `${CART_ICON}<span>${on ? "On Shopping List" : "Add to Shopping List"}</span>`;
    b.setAttribute("aria-pressed", String(on));
    b.title = on
      ? "Take this recipe off your shopping list"
      : "Add this recipe's ingredients to your shopping list";
  };
  paint();
  b.addEventListener("click", () => {
    setInList(path, !hasItem(list, path));
    paint();
  });
  return b;
}

// #/Shopping-List: recipe entries on top (each with its own Batch Size and a
// Remove button), merged amounts below, exports in the side dock.
async function showShoppingList() {
  document.title = "Shopping List — Cameron Family Recipes";
  content.innerHTML = `<article class="prose fade"><h1>Shopping List</h1><p>Loading…</p></article>`;
  await renderShoppingPage({
    content,
    items: list,
    rules: () => prefs.rules,
    getText,
    entries,
    onBatch: (path, f) => {
      const it = list.find((i) => i.path === path);
      if (it) it.batch = f;
      saveList(list);
      refreshShopping(); // merged amounts follow the new batch size
    },
    onRemove: (path) => {
      list = removeItem(list, path);
      saveList(list);
      renderListCount();
      showShoppingList();
    },
    onClear: () => {
      list = [];
      saveList(list);
      renderListCount();
      showShoppingList();
    },
  });
  setActiveNav(sidebar, SHOPPING); // nothing in the README nav matches this route
}

/* preferences menu ------------------------------------------------------ */

const RULE_MODES = ["half", "double", "custom", "exclude"];

function addRule(name) {
  name = name.trim();
  if (!name) return;
  if (!prefs.rules.some((r) => r.name.toLowerCase() === name.toLowerCase()))
    prefs.rules.push({ name, mode: "half", factor: 0.5 });
  savePrefs();
  renderPrefsMenu();
  applyIngredientTransforms();
  $("#pi-input")?.focus();
}

function setRuleMode(i, mode) {
  const r = prefs.rules[i];
  if (!r) return;
  if (mode === "exclude") {
    r.exclude = true;
    delete r.mode;
    delete r.factor;
  } else {
    r.exclude = false;
    if (mode === "half") { r.mode = "half"; r.factor = 0.5; }
    else if (mode === "double") { r.mode = "double"; r.factor = 2; }
    else { r.mode = "custom"; if (!(r.factor > 0)) r.factor = 1.5; }
  }
  savePrefs();
  renderPrefsMenu();
  applyIngredientTransforms();
}

function renderPrefsMenu() {
  const rows = prefs.rules
    .map((r, i) => {
      const mode = r.exclude ? "exclude" : r.mode;
      const btn = (m, label) =>
        `<button type="button" class="pi-mode${mode === m ? " on" : ""}" data-mode="${m}" data-i="${i}">${label}</button>`;
      const custom = mode === "custom"
        ? `<input class="pi-custom on" type="number" min="0.25" max="100" step="0.25" value="${r.factor}" data-i="${i}" aria-label="Custom multiplier for ${esc(r.name)}">`
        : btn("custom", "Custom");
      return `<div class="pi-rule"><span class="pi-name" title="${esc(r.name)}">${esc(r.name)}</span>${btn("half", "½×")}${btn("double", "2×")}${custom}${btn("exclude", "Exclude")}<button type="button" class="pi-mode pi-del" data-del="${i}" title="Remove rule" aria-label="Remove rule for ${esc(r.name)}">×</button></div>`;
    })
    .join("");
  $("#sp-ing").innerHTML =
    `<div class="pm-title">Ingredient rules</div>
     <div class="pi-search">
       <input id="pi-input" type="text" placeholder="Ingredient name…" autocomplete="off" spellcheck="false" aria-label="Search ingredients to add a rule">
       <div id="pi-suggest" class="pi-suggest" hidden></div>
     </div>
     <div class="pi-rules">${rows || '<p class="pi-empty">No rules yet. Search for an ingredient, then choose ½×, 2×, a custom multiplier, or Exclude — applied on every recipe.</p>'}</div>
     <p class="pi-note">Excluded ingredients are removed from Ingredients lists and from the Method text.</p>`;
}

// Matches canonical names and alias spellings ("sriracha sauce" finds
// the "Sriracha" group). `also` carries the alias the query hit.
function suggestIngredients(q) {
  const key = q.trim().toLowerCase();
  if (!key) return [];
  const hits = [];
  for (const e of ingredientVocab.values()) {
    const nameHit = e.name.toLowerCase().includes(key);
    let also = "";
    if (!nameHit) {
      for (const a of e.aliases || [])
        if (a.toLowerCase().includes(key)) { also = a; break; }
      if (!also) continue;
    }
    hits.push({ e, also });
  }
  return hits
    .sort((a, b) => b.e.recipes - a.e.recipes || a.e.name.localeCompare(b.e.name))
    .slice(0, 12);
}

function renderSuggest() {
  const input = $("#pi-input");
  const box = $("#pi-suggest");
  if (!input || !box) return;
  const q = input.value.trim();
  const list = suggestIngredients(q);
  let html = list
    .map(
      ({ e, also }) =>
        `<button type="button" class="pi-sug" data-add="${esc(e.name)}"><span>${esc(e.name)}${also ? `<span class="pi-alias">also “${esc(also)}”</span>` : ""}</span><span class="pi-count">${e.recipes} recipe${e.recipes > 1 ? "s" : ""}</span></button>`,
    )
    .join("");
  if (q && !list.some((x) => x.e.name.toLowerCase() === q.toLowerCase()))
    html += `<button type="button" class="pi-sug pi-add" data-add="${esc(q)}"><span>Add “${esc(q)}”</span></button>`;
  box.innerHTML = html;
  box.hidden = !html;
}

function wireSitePrefs() {
  const open = (on) => {
    prefsMenu.hidden = !on;
    prefsBtn.setAttribute("aria-expanded", String(on));
    document.body.classList.toggle("prefs-open", on); // topbar must paint above #sl-dock
    if (on) {
      syncConsentNote();
      closeFavMenu(); // topbar dropdowns are mutually exclusive
    }
  };
  closeSitePrefs = () => open(false);
  prefsBtn.addEventListener("click", () => open(prefsMenu.hidden));

  // Theme, Theme Colors and Ingredient Preferences expand in place.
  prefsMenu.addEventListener("click", (e) => {
    const acc = e.target.closest(".sp-acc");
    if (!acc) return;
    const body = document.getElementById("sp-" + acc.dataset.sp);
    if (!body) return;
    const on = body.hidden;
    body.hidden = !on;
    acc.setAttribute("aria-expanded", String(on));
  });
  $("#pm-consent").addEventListener("click", flipConsent);

  renderPrefsMenu(); // the Ingredient Preferences section body

  let piTimer = 0;
  prefsMenu.addEventListener("input", (e) => {
    if (!e.target.closest("#pi-input")) return;
    clearTimeout(piTimer);
    piTimer = setTimeout(renderSuggest, 120); // same debounce feel as search
  });
  prefsMenu.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.closest("#pi-input")) {
      e.preventDefault();
      if (e.target.value.trim()) addRule(e.target.value);
    }
  });
  prefsMenu.addEventListener("click", (e) => {
    const add = e.target.closest("[data-add]");
    if (add) return addRule(add.dataset.add);
    const del = e.target.closest("[data-del]");
    if (del) {
      prefs.rules.splice(+del.dataset.del, 1);
      savePrefs();
      renderPrefsMenu();
      applyIngredientTransforms();
      return;
    }
    const m = e.target.closest("[data-mode]");
    if (m) setRuleMode(+m.dataset.i, m.dataset.mode);
  });
  prefsMenu.addEventListener("change", (e) => {
    const inp = e.target.closest(".pi-custom");
    if (!inp) return;
    const r = prefs.rules[+inp.dataset.i];
    const v = Number(inp.value);
    if (r && Number.isFinite(v) && v > 0 && v <= 100) {
      r.exclude = false;
      r.mode = "custom";
      r.factor = v;
      savePrefs();
      applyIngredientTransforms();
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#prefs-wrap")) open(false);
  });
  window.addEventListener("hashchange", () => open(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !prefsMenu.hidden) {
      open(false);
      prefsBtn.focus();
    }
  });
}

/* ---------------------------------------------------------- imgur lightbox */

const lightbox = $("#lightbox");
const lightboxImg = $("#lightbox-img");

function wireLightbox() {
  // Imgur post links (https://imgur.com/<id>) open the photo in an overlay;
  // clicking the photo opens the original post in a new tab, clicking the
  // dimmed surround closes it.
  const IMGUR = /^https?:\/\/imgur\.com\/([A-Za-z0-9]+)\/?$/i;
  const openPost = (href) => window.open(href, "_blank", "noopener");
  lightboxImg.onerror = () => {
    lightbox.hidden = true;
    openPost(lightbox.dataset.href);
  };
  content.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a) return;
    const m = a.href.match(IMGUR);
    if (!m) return;
    lightboxImg.src = `https://i.imgur.com/${m[1]}.jpg`;
    lightboxImg.alt = a.textContent.trim() || "Recipe photo";
    lightboxImg.title = "Open on Imgur";
    lightbox.dataset.href = a.href;
    lightbox.hidden = false;
    e.preventDefault();
  });
  lightbox.addEventListener("click", (e) => {
    if (e.target === lightboxImg) openPost(lightbox.dataset.href);
    else lightbox.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !lightbox.hidden) lightbox.hidden = true;
  });
}

/* ------------------------------------------------------------------- boot */

async function main() {
  // The mobile topbar wraps the search onto its own row; keep --header-h
  // synced to the real height so drawer, backdrop, and menus sit flush.
  const topbar = $(".topbar");
  const setHeaderH = () =>
    document.documentElement.style.setProperty("--header-h", `${topbar.offsetHeight}px`);
  setHeaderH();
  window.addEventListener("resize", setHeaderH);

  buildPaletteMenu();
  buildThemeOpts();
  applyTheme();
  wireTheme();
  wireFavMenu();
  wireSitePrefs();
  renderListCount();
  wireClearConfirm();
  wireCookieBanner();
  wireMenu();
  wireSearch();
  wireLightbox();
  wireNavStars();

  const readme = await getText(HOME);
  entries = buildNav(parseReadme(readme), sidebar);
  syncNavStars();

  window.addEventListener("hashchange", () => {
    showPage(currentPath());
    closeSearch();
  });
  await showPage(currentPath());
  buildIndex([...entries.keys()]); // warms the full-text index in the background
}

main();
