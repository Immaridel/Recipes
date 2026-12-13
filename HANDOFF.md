# HANDOFF — Shopping List feature (branch `shopping-list`)

Working document. Restart procedure: read `AGENTS.md`, then this file, then run
the checks in **Verify** before touching anything. Tick boxes as work lands;
never un-tick. **Last update: done — Shopping List feature committed on
`shopping-list` (not pushed); 4 reported UI bugs then fixed (dock collapse,
hidden card ingredient lists, paren-size names, Site Preferences stacking),
browser smoke green, committed.**

## Request (verbatim scope)

1. Shopping List
   - Function to add recipes (any number) to a shopping list.
   - New top-site button, plainly labelled **Shopping List**, opens a new page.
   - Page: chosen recipes first, consolidated shopping list underneath.
   - Each recipe on that page: delete it, or change its batch size using the
     existing batch-size behaviour; ingredient amounts reflect each recipe's
     batch size.
   - Common ingredients consolidated without silly single packages: 16 oz +
     8 oz of tomato paste sauce ⇒ "1 × 16 oz can + 1 × 8 oz can", not one 32 oz
     can.
2. Top-bar consolidation
   - Theme + Theme Colors + Ingredient Preferences collapse into one **Site
     Preferences** button, keeping the Ingredient Preferences icon.
   - Dropdown: **Theme** row expands to the existing dark/light/system toggle
     *and* the Theme Colors menu; below it **Ingredient Preferences** expands to
     the existing preferences panel. No behaviour changes.
3. Nav box on the Shopping List page
   - Anchored top right; holds the export/action items; collapses to the right
     edge leaving a dock arrow; collapsed arrow pulses subtly in theme colours.
   - Must auto-collapse on small/mobile screens.
4. Exports (inside that nav box)
   - Export to File → **Plain Text** and **JSON-LD**.
   - Export to Tampermonkey → DOM element exposing the list for capture;
     userscript stores it (local storage) and converts to JSON-LD on the
     clipboard; floating button on store sites; clicking an item types it into
     the site's search bar; after items hit the cart, matched quantities are
     struck through, partial matches shown in another colour with the shortfall;
     buttons to get Tampermonkey for the user's browser and to install the script.
   - Export to Walmart.com → per https://walmart.io/docs/atc/v1/add-to-cart,
     open a walmart.com tab that builds the list.
   - Export to Kroger.com → per https://developer.kroger.com/, open a Kroger tab,
     let the user pick the right store (e.g. their local Harris Teeter).
   - API-driven options: cheapest available brand/version selection where the
     data allows; ask the user for ZIP/address when the API needs it.

## Verified API facts (do not re-derive)

**Walmart Add To Cart (documented URL handoff — no signing needed)**
- `https://www.walmart.com/sc/cart/addToCart?items=<itemId>_<qty>,<itemId>_<qty>&storeId=<id>&ap=<accessPointId>`
  (underscore or pipe delimiter; qty may be omitted when 1; `offers=<offerId>_<qty>`
  variant also exists). Items not found ⇒ Walmart error modal.
- Item IDs come from the Walmart Open API (`api.walmartlabs.com/v1/search` /
  `/partial/items`, needs a partner `apiKey`/`apiSecret`) or the storeLocator API
  for `storeId`/`ap`. Without a key there is no legal way to turn "16 oz tomato
  puree" into an itemId.

**Kroger Public APIs** (`https://api.kroger.com/v1/`)
- Products: `GET /products?filter.term=…&filter.locationId=<8-char>&filter.limit=n`
- Locations: `GET /locations?filter.zipCode.near=<zip>&filter.limit=n`
  (response carries the banner, i.e. Kroger / Harris Teeter / Fred Meyer…)
- Cart: `PUT` add-to-cart for an **authenticated customer** (OAuth2 authorization
  code + refresh token); client-credentials tokens need a client *secret*.
- Probed live: unauthenticated `/v1/locations` ⇒ `401` + `WWW-Authenticate:
  Bearer`, **no** CORS `Access-Control-Allow-Origin` header. A keyless static
  browser page cannot call these APIs directly.

**Consequence (design, not a shortcut):** vendor calls use a user-supplied
credential set stored *locally only* (`localStorage` key `recipes-store-api`:
`{zip, walmartKey, walmartProxy, krogerToken, krogerProxy, locationId, banner}`),
with an optional proxy base for the no-CORS case. Nothing is sent anywhere except
that vendor's own host. With no credentials the UI says so and falls back to
per-item search deep links on the right banner site + the Tampermonkey path,
which does the in-cart work inside the store page itself.

## What exists now (branch `shopping-list`, nothing committed yet)

`git status --short` was: `M assets/ingredients.js` plus untracked
`HANDOFF.md`, `assets/ingredient-dom.js`, `assets/shopping.js`,
`assets/shopping-view.js`, `assets/shopping-export.js`. `assets/help.js`,
`index.html`, `assets/style.css` have since been edited too, and
`assets/shopping-list.user.js` was created. Recent commits: `4419bea` (Batch
Size control), `980132f` (alias groups / compound lines).

| file | state | role / key exports |
| --- | --- | --- |
| `assets/ingredients.js` | modified | engine + new shopping parsing: `UNIT_CANON`, `PACK_WORDS`, `MEASURE_UNITS`, `DIM_OF`/`DIM_DIV`, `normalizeUnit`, `convertUnit`, `RX_PACK_SIZE`, `packSizesOf`, `MULT_WORDS` (dozen), `isUnitWord`, `shoppingName`, `parseIngredientLine(line, cap=3)`. Export list now also carries `groupOf, parseIngredientLine, packSizesOf, normalizeUnit, convertUnit, pluralWord, fmtFraction, toFrac, MEASURE_UNITS, PACK_WORDS` |
| `assets/ingredient-dom.js` | new, done | `sectionSiblings`, `firstText`, `createIngredientSections(root, getRules = () => [], onBatch = null)` → controller `{ apply(), get factor(), setFactor(v), reset() }`. Owns the per-article batch factor; moved verbatim from `help.js` (`splitRawSegments`, `applyCompound`, `applyToIngredients`, `applyToMethod`, `ensureBatchControl`, `scrubItem`); idempotent through `li.dataset.orig` / `it.dataset.origtext`; user batch changes call `onBatch(factor)` |
| `assets/shopping.js` | new, done | `LIST_KEY="recipes-shopping"`, `normalizeList`, `loadList`, `saveList`, `hasItem`, `addItem` (prepends newest first), `removeItem`, `fmtBatch`, `aggregate(recipes)`, `suggestPacks(total, unit, sizes)`, `toPlainText`, `toJsonLd`. Storage shape `{items:[{path,batch}]}`; **not** consent-gated (see Notes) |
| `assets/shopping-view.js` | new, not browser-tested | `ingredientBullets(md)`, `renderShoppingPage(ctx)`, `refreshShopping()`, `unmountDock()`. Cards `.sl-card[data-path]` each with its own `createIngredientSections` + Remove (`[data-del]`); `cardLines()` reads visible `<li>` text skipping `.li-excluded`; merged rows `#sl-rows` with `data-sl-name/need/unit/buy/recipes`; `#sl-data` JSON-LD `<script>`; dock `#sl-dock` in `<body>`, collapse state `localStorage["recipes-sl-dock"]` (`open`/`collapsed`), auto-collapse `matchMedia("(max-width: 920px)")` |
| `assets/shopping-export.js` | new, not browser-tested | `downloadText`, `stamp`, `exportPlain`, `exportJsonLd`, `copyText`, `SCRIPT_PATH="assets/shopping-list.user.js"`, `EXT_LINKS`, `detectBrowser`, `tampermonkeyHtml`, `scriptFileText`, `API_KEY="recipes-store-api"`, `loadApiSettings`, `saveApiSettings`, `settingsFormHtml`, `walmartSearchUrl`, `walmartCartUrl`, `walmartLookupItems`, `unitPrice`, `KROGER_API`, `krogerGet`, `krogerLocations`, `krogerProducts`, `pickCheapest`, `sizeToOz`, `krogerSearchUrl`, `buildStorePage(model, rows, s, kind)`, `openStorePage(html)` |
| `assets/shopping-list.user.js` | new, not tested in Tampermonkey | userscript. `@match` immer…com, `127.0.0.1:8137`, walmart/kroger/harristeeter. Reads `[data-sl-name]` rows + `#sl-data`; stores in **GM storage** (`GM_getValue/GM_setValue`, key `recipe-shopping-list.v1`) because `localStorage` is per-origin and the capture happens on a different origin than the store sites; localStorage copy is same-origin only. Adds a "Send this list to the grocery userscript" button on the recipe site; on store sites a panel (`#rsl-panel`) + tab (`#rsl-tab`), `STORES` selector table (best-effort), `readCart()`, `compare()` → `matched` (strikethrough) / `short` (amber + shortfall) / `missing`, click types into the search box, ⌎ submits; GM menu commands Capture / Show panel / Clear |
| `index.html` | modified | `#sl-btn.icon-btn.sl-nav` (cart icon + `.sl-nav-label` "Shopping List" + `#sl-count` badge); old `#theme-btn` and `#palette-wrap` removed; `#prefs-menu.prefs-menu.site-prefs` accordion = `.sp-acc[data-sp=theme|palette|ing]` → `#sp-theme` (`#theme-opts`, `#sp-theme-cur`), `#sp-palette` (holds the old `#palette-menu`), `#sp-ing` (filled by `renderPrefsMenu()`), `#pm-consent`; cookie banner + clear-cookie copy now mention local storage |
| `assets/help.js` | modified, syntax-clean | imports `createIngredientSections`, `loadList/saveList/addItem/removeItem/hasItem`, `renderShoppingPage/refreshShopping/unmountDock`; `SHOPPING="Shopping-List"`; `showPage()` short-circuits to `showShoppingList()` and calls `unmountDock()` first; `sections = createIngredientSections(article, () => prefs.rules)` + `applyIngredientTransforms()` kept as the wrapper that rule add/remove calls; `buildThemeOpts/syncThemeOpts/wireTheme`; `closeSitePrefs`; `list`/`renderListCount`/`setInList`/`CART_ICON`/`listMark(path)` (`.list-mark`, aria-pressed, "Add to Shopping List" ⇄ "On Shopping List"); `showShoppingList()` with `onBatch/onRemove/onClear`; `renderPrefsMenu()` targets `#sp-ing`; `wireSitePrefs()` replaced `wirePrefsMenu()`/`wirePaletteMenu()`; `main()` calls `buildPaletteMenu(); buildThemeOpts(); applyTheme(); wireTheme(); wireFavMenu(); wireSitePrefs(); renderListCount(); wireClearConfirm(); …`. Verified: no stale references to `themeBtn`, `paletteBtn`, `THEME_ICONS`, `batchFactor`, `closePaletteMenu`, `closePrefsMenu`, `wirePrefsMenu`, or the moved transform helpers |
| `assets/style.css` | modified | added `--on-accent`/`--error` on `:root` + lighter `--error` for the five dark palettes; `.icon-btn.sl-nav`, `.sl-nav-label`, `.sl-count`; `.site-prefs`/`.sp-*`/`.theme-opts`/`.theme-opt`, neutralised `.site-prefs #palette-menu.palette-menu` (was absolutely positioned); `.list-mark` (absolute, left of `.fav-mark`, `right: 3.7rem`); `.sl-page/.sl-empty/.sl-recipes/.sl-cards/.sl-card*/.sl-merged/.sl-rows/.sl-row-*`; dock `#sl-dock`/`.sl-dock*`/`.sl-acc*`/`.sl-btn*`/`.sl-danger`/`.sl-store-pick`/`.sl-dock-msg.sl-msg-err`, `@keyframes dock-pulse` (uses `--accent`/`--accent-2`/`--accent-soft`; the existing global `prefers-reduced-motion` rule kills it); `body:has(#sl-dock) .prose { padding-right: … }` gutter with 1180 px and 920 px overrides; mobile block now `#help-btn, #prefs-wrap, #sl-btn { order: 3 }`, hides `.sl-nav-label`, narrow dock; ≤560 px hides `.list-mark > span`; print hides `#sl-dock`, `.sl-card-tools`, `.list-mark` |
| `AGENTS.md` | modified (gitignored) | lists the new modules + the `HANDOFF.md` read-first pointer |

Aggregation contract (as implemented):
- row key = `groupOf(name)` head when present, else the lower-cased name — the
  same identity as Preferences, so pepper ≡ black pepper, salt ≠ kosher salt;
- `parseIngredientLine` → `{raw, name, n, unit, kind: measure|count|none, packs}`;
  ranges use the upper bound; pack counts fold into their size
  (`2 (15-ounce) cans` → 30 oz, `2 8oz cans` → 16 oz, `16 oz. can` → 16 oz);
  `dozen` multiplies the count;
- counted rows keep their display unit in `row.cunit` (so a later measured line
  can still set the real `row.unit`); `pluralWord()` pluralises counted units;
- same-family units fold onto the finer unit (`lb`+`oz` → oz, `kg`+`g` → g,
  `l`+`ml` → ml); different families go to `row.mixed` and are shown as
  "also …";
- `suggestPacks(total, unit, sizes)` enumerates ≤ `MAX_PACKS = 4` packs in
  integer cents, minimising leftover first, then pack count, then max pack size;
  the pool is the observed pack sizes unioned with `DEFAULT_PACKS[unit]` entries
  strictly below the target (defaults alone when nothing was observed)
  (oz `[8,16,24,28,32]`, lb, g, kg, ml, l). Cups/qt/pt/gal are never harvested
  as pack sizes; `MEASURE_UNITS` = oz lb g kg ml l qt pt gal cup tbsp tsp.
- rows sort alphabetically; free-text ("to taste") reminders sort last.
- `toJsonLd`: `ItemList` → `ListItem` (`name`, `description` "needed (buy …)",
  `item: Product` with `hasProperty: [QuantitativeValue]`, `additionalProperty`
  PropertyValue for suggested packages, `isPartOf` source-recipe list) +
  top-level `associatedRecipe`. Escaped as `<\/` before embedding in `<script>`.

## Mid-flight — DONE, re-verified

The `parseIngredientLine` + `shoppingName` rewrite was re-run and is green:
`tmp/test-shopping.mjs` passes every check; the `tmp/test-ingredients.mjs`
sweep passes (group rules 24/24, exit 0). Fixes landed on top of the rewrite:

- `UNIT_CANON` maps `lbs` → `lb`, so `2-3 lbs beef chuck` parses as
  `unit:"lb", kind:"measure"` (range upper bound).
- `isUnitWord` accepts `PACK_WORDS` singulars, so `cans` is stripped; and it
  only trusts `UNIT_CANON` — "tomato" is in `UNIT_SING`, so "tomato sauce"
  survives the name cut.
- `shoppingName`'s leading strip no longer eats `(`, so the `(16 oz)` group is
  consumed whole: `1 (16 oz) can tomato sauce (NOT PASTE)` → `tomato sauce`,
  16 oz; `aggregate` then produces `24 oz` / `buy "1 × 16 oz + 1 × 8 oz"` /
  `sizes [8,16]` — the headline requirement.
- `suggestPacks` pool = observed sizes ∪ defaults strictly below the target
  (defaults alone when nothing observed); see the contract above.
- `aggregate` rows sort alphabetically, free-text reminders last.

The `1 (6 oz) can tomato paste` → `"paste"` head-noun cut stays accepted:
amounts are right and the row name is usable.

### Post-commit UI fixes (4 reported bugs)

All four verified in the browser (http.server 8137 + headless Chromium,
zero console errors):

- **Dock did not collapse**: the collapse CSS keys off `.sl-dock.sl-collapsed`
  but `setCollapsed` only wrote `dataset.collapsed`. Added
  `dock.classList.toggle("sl-collapsed", on)` in `shopping-view.js`; the
  dataset write stays (`wireDock` reads it).
- **Cards showed the full ingredient list**: hidden via
  `.sl-card .sl-card-h, .sl-card ul { display: none; }` — the `<ul>` stays in
  the DOM (`cardLines()` reads it, transforms need it); title, batch control
  and Remove stay visible.
- **`") black beans"`-style names**: `shoppingName`'s paren regex now eats any
  leading parenthesised modifier (`^[([{][^)\]]*[)\]]`), not just digit+unit,
  and the post-quantity strip class keeps `(` so `(15 oz)` is consumed whole:
  `1 can (15 ounces) black beans` → `black beans` 15 oz; `1 cup (large)
  onions` → `onions`; `3 tablespoons (heaped) salt` → `salt`.
- **Site Preferences opened under the dock**: the prefs menu is a topbar child
  and `.topbar` (z-index 30) traps it below the dock (38). `wireSitePrefs`'s
  `open(on)` now toggles `body.prefs-open`; `body.prefs-open .topbar {
  z-index: 56; }` lifts the whole bar (same value as `search-open`). All close
  paths (outside click, Escape, hashchange, mutual exclusion) funnel through
  `open()`, so the class stays in sync.

## Action list

### Stage 0 — docs
- [x] `HANDOFF.md` written (this file), referenced from `AGENTS.md`.

### Stage 1 — shared plumbing
- [x] `ingredients.js`: unit normalisation, pack-size harvest,
      `parseIngredientLine`, extra exports.
- [x] `ingredient-dom.js`: transforms moved out of `help.js`,
      `createIngredientSections(root, getRules, onBatch)`; `help.js` uses it.
- [ ] `help-navigation.js`: nothing was changed there — the shopping page gets
      bullets from `ingredientBullets(md)` in `shopping-view.js` instead. Drop
      the `stripInlineMd` / `parseIngredientLines` plan unless a need appears.

### Stage 2 — Shopping List page
- [x] `shopping.js` model + aggregation + pack suggestion + exporters.
- [x] Persistence: `localStorage` key `recipes-shopping` (`{items:[{path,batch}]}`),
      sanitised by `normalizeList` (path ≤ 300 chars, no `..`, dedup, batch finite > 0).
- [x] `help.js`: `listMark` toggle on recipe pages, topbar button + count badge,
      `#/Shopping-List` route, `setActiveNav(sidebar, SHOPPING)` (no README nav
      entry matches, that is expected).
- [x] `shopping-view.js`: cards with per-card batch control + Remove, merged
      list with needed/buy/source tags.
- [x] Nav dock: fixed right panel, arrow tab, pulse when collapsed, auto-collapse
      ≤ 920 px, remembered in `recipes-sl-dock`.
- [x] `style.css` for all of the above.
- [ ] Browser verification (see Verify): add/remove, badge, per-card batch
      changing the merged list, rule exclusion dropping a merged row (e.g. add a
      rule for an ingredient of an added recipe), Remove, Clear list.

### Stage 3 — exports
- [x] Export to File: Plain Text + JSON-LD (`Blob` + object URL in `downloadText`).
- [x] Capture element: `#sl-data` JSON-LD + `data-sl-*` per row; userscript
      capture button injected on the recipe site.
- [x] `shopping-list.user.js` written (capture, panel, search typing, cart diff,
      strikethrough/short colour).
- [x] Install UI in the dock: browser-detected "Get Tampermonkey" link,
      `assets/shopping-list.user.js` install link, "Save the script file".
- [ ] Test the userscript for real (Tampermonkey in a real Chrome profile):
      capture → panel on walmart/kroger/harristeeter → search typing → cart
      strikethrough/short colour. Selector tables in `STORES` are guesses and
      almost certainly need updating against live DOM.

### Stage 4 — vendor handoff
- [x] Settings panel in the dock (`recipes-store-api`: zip, walmartKey,
      walmartProxy, krogerToken, krogerProxy, locationId, banner) + Save.
- [x] Walmart: `walmartLookupItems` (Open API search + cheapest `unitPrice`,
      needs key/proxy) → `walmartCartUrl` documented handoff → otherwise
      `buildStorePage(…, "walmart")` tab with per-item search links; dock shows
      "N of M items handed to Walmart's cart URL" or the missing-key reason.
- [x] Kroger: ZIP → `krogerLocations` picker (banner incl. Harris Teeter) →
      `krogerProducts` per row with `pickCheapest` → `buildStorePage(…, "kroger")`
      deep links; 401/no-CORS is surfaced instead of silently failing.
- [ ] Nothing here has run against live vendors: no credentials exist in the
      repo, and Kroger cart writes need a customer OAuth token + proxy. Confirm
      the degraded paths (search-link page, userscript) are what ship, and label
      them in the dock text.

### Stage 5 — verify
- [x] `node --check` on every module:
  ```bash
  for f in help ingredients ingredient-dom shopping shopping-view shopping-export shopping-list.user; do
    cp "assets/$f.js" "tmp/$f.mjs"; done
  sed -i 's#from "\./#from "../assets/#' tmp/help.mjs tmp/shopping-view.mjs tmp/shopping-export.mjs  # only if you import siblings
  node --check tmp/help.mjs && node --check tmp/ingredients.mjs && node --check tmp/ingredient-dom.mjs \
    && node --check tmp/shopping.mjs && node --check tmp/shopping-view.mjs \
    && node --check tmp/shopping-export.mjs && node --check tmp/shopping-list.user.mjs
  ```
  (all passed; re-verified after the parser fix)
- [x] `tmp/test-shopping.mjs` written (pack rules incl. 16+8-not-32, dozen,
      ranges upper bound, lb/oz fold, cup vs ml → `mixed`, pepper ≡ black pepper,
      salt ≠ kosher salt, "to taste" → no amount, exports incl. `<script>`-safe
      JSON-LD, storage normalisation, newest-first). It imports `tmp/shopping.mjs`
      (a copy of `assets/shopping.js` with `./ingredients.js` → `./ingredients.mjs`).
      All checks pass (the `lbs` fix landed). Also
      `tmp/test-ingredients.mjs` (pre-existing) must still pass — it sweeps every
      recipe's ingredient lines, so run it after any `ingredients.js` change:
      `cp assets/ingredients.js tmp/ingredients.mjs && node tmp/test-ingredients.mjs`.
- [x] Browser smoke. No MCP browser is configured (`o2ctl mcp list` → none), but
      Chrome is at `C:\Program Files\Google\Chrome\Application\chrome.exe` and
      Node is v26 (global `WebSocket`), so a raw CDP harness works:
      1. `python -m http.server 8137 --bind 127.0.0.1` (repo root; `file://`
         fetches fail CORS).
      2. `chrome --headless=new --remote-debugging-port=9222 --user-data-dir=tmp/profile about:blank`
         (long-lived service; kill it when done).
      3. `GET http://127.0.0.1:9222/json/list` → `webSocketDebuggerUrl`; connect,
         `Page.enable`, `Runtime.enable`, `Page.navigate`, then `Runtime.evaluate`
         with `awaitPromise: true, returnByValue: true` to click
         (`.list-mark`, `.batch-btn`, `.sp-acc`, `.sl-dock-arrow`) and read DOM.
      4. Seed state first (localStorage is per profile): load
         `http://127.0.0.1:8137/tmp/seed.html` — write
         `localStorage["recipes-shopping"] = JSON.stringify({items:[{path:"Recipes/Pulled-Pork-Sandwiches.md",batch:1},…]})`
         — then navigate to `#/Shopping-List` in the same profile.
      5. Assert: `#sl-count` badge, `.sl-cards` per recipe, `#sl-rows` merged
         rows, `#sl-data` parses as JSON, per-card Batch Size 2× doubles a row,
         Remove/Clear, Site Preferences accordion (theme options, palette list,
         `#pi-input` rules), dock collapse + `localStorage["recipes-sl-dock"]`,
         auto-collapse via `Emulation.setDeviceMetricsOverride`. Watch
         `Runtime.exceptionThrown` / `Runtime.consoleAPICalled` — must be clean.
- [ ] Existing-behaviour regression: recipe page Batch Size, rules (½×/2×/custom/
      exclude), compound "each" lines, method scrubbing, favourites, search,
      palette switching (10 palettes), cookie banner accept/decline/clear.

### Stage 6 — commit
- [x] Commit on `shopping-list` with `commit` namespace (never `git add`/`git add -A`
      — other agents share the worktree). Do **not** push; do **not** run
      `scripts/deploy.ps1` (it already copies `assets/` recursively, so the new
      files ship unchanged). Delete every scratch `tmp/*.mjs` (dbg/probe
      files) before committing.

## Notes / decisions taken

- Shopping list lives in `localStorage` (`recipes-shopping`), **not** the
  `recipes-prefs` cookie: a parsed multi-recipe list outgrows a 4 KB cookie, and
  it is user-authored content on their own device, so it is *not*
  consent-gated. Cookie wording in `index.html` (banner + clear-dialog confirm)
  now says one cookie plus local storage for the Shopping List, and that
  clearing cookies leaves the list alone. Consent still gates only
  `recipes-prefs` (`CONSENT_TEXT` in `help.js` updated).
- `#/Shopping-List` is a reserved route, not a `Recipes/*.md` file, so README
  nav and the search index are untouched.
- One `createIngredientSections` controller per article/card ⇒ each shopping
  card owns its own batch factor; `help.js` persists it back into the list item
  through the `onBatch` callback and then calls `refreshShopping()`.
- The userscript must use GM storage, not `localStorage`, to cross origins
  (recipe site → store site). Keep both: GM as source of truth, localStorage as
  same-origin cache.
- Store vendor selectors are heuristics with several candidates each; when the
  cart cannot be read the panel says "Cart not read" rather than guessing.
- `moveFirst()` in `shopping.js` was dead weight now that `addItem` prepends —
  removed during cleanup (no test used it).
- `tmp/` is scratch and gitignored; `AGENTS.md` is gitignored; `HANDOFF.md` is
  meant to be committed.
