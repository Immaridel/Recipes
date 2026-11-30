// Core site logic: fetch + markdown rendering, hash routing, full-text
// search over every recipe, theme switching, and the mobile nav drawer.
// Navigation tree building lives in help-navigation.js.

import { parseReadme, buildNav, setActiveNav } from "./help-navigation.js";

const HOME = "README.md";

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
  if (path === HOME) {
    document.title = "Cameron Family Recipes";
    content.innerHTML =
      `<div class="hero fade">
         <h1>Cameron Family Recipes</h1>
         <img class="crest" src="assets/Cameron-Family-Crest.webp"
              alt="Cameron family crest" width="500" height="500">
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
        docs.set(path, (await getText(path)).toLowerCase());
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
}

function wireSearch() {
  let timer = 0;
  searchInput.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(renderResults, 120);
  });
  searchInput.addEventListener("focus", () => {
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
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".search")) closeSearch();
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
const DEFAULTS = { mode: "auto", light: "linen", dark: "slate" };

const themeBtn = $("#theme-btn");
const paletteBtn = $("#palette-btn");
const paletteMenu = $("#palette-menu");
const THEME_ICONS = {
  auto: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  light: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/></svg>',
  dark: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 13.5A8.5 8.5 0 1 1 10.5 4a7 7 0 0 0 9.5 9.5Z"/></svg>',
};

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
  denied: "Cookies declined — choices apply to this visit only.",
  allowed: "Cookies save these choices for your next visit.",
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
  const allow = consent() === "denied";
  localStorage.setItem(CONSENT_KEY, allow ? "allowed" : "denied");
  localStorage.removeItem(LEGACY_THEME_KEY);
  if (allow) savePrefs();
  else document.cookie = `${PREFS_COOKIE}=; path=/; max-age=0`;
  syncConsentNote();
}

const darkMq = matchMedia("(prefers-color-scheme: dark)");
darkMq.addEventListener("change", () => {
  if (prefs.mode === "auto") applyTheme();
});

function applyTheme() {
  const isDark = prefs.mode === "dark" || (prefs.mode === "auto" && darkMq.matches);
  document.documentElement.dataset.palette = isDark ? prefs.dark : prefs.light;
  themeBtn.innerHTML = THEME_ICONS[prefs.mode];
  themeBtn.title = `Theme: ${prefs.mode} (click to change)`;
  themeBtn.setAttribute("aria-label", `Theme: ${prefs.mode}. Click to change.`);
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

function wireTheme() {
  themeBtn.addEventListener("click", () => {
    prefs.mode = MODES[(MODES.indexOf(prefs.mode) + 1) % MODES.length];
    savePrefs();
    applyTheme();
  });
}

function wirePaletteMenu() {
  const open = (on) => {
    paletteMenu.hidden = !on;
    paletteBtn.setAttribute("aria-expanded", String(on));
    if (on) syncConsentNote();
  };
  paletteBtn.addEventListener("click", () => open(paletteMenu.hidden));
  $("#pm-consent").addEventListener("click", flipConsent);
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".menu-wrap")) open(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !paletteMenu.hidden) {
      open(false);
      paletteBtn.focus();
    }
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

/* ------------------------------------------------------------------- boot */

async function main() {
  buildPaletteMenu();
  applyTheme();
  wireTheme();
  wirePaletteMenu();
  wireCookieBanner();
  wireMenu();
  wireSearch();

  const readme = await getText(HOME);
  entries = buildNav(parseReadme(readme), sidebar);

  window.addEventListener("hashchange", () => {
    showPage(currentPath());
    closeSearch();
  });
  await showPage(currentPath());
  buildIndex([...entries.keys()]); // warms the full-text index in the background
}

main();
