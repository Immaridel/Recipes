// Builds the left-hand navigation tree from README.md so the README stays
// the single source of truth for categories and links. Imported by help.js.

export const CHEVRON =
  '<svg class="chevron" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">' +
  '<path d="M5 3l6 5-6 5" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round"/></svg>';

export const starIcon = (on) =>
  '<svg viewBox="0 0 24 24" width="19" height="19" ' +
  `fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.7" ` +
  'stroke-linejoin="round" aria-hidden="true">' +
  '<path d="m12 3.4 2.6 5.3 5.9.86-4.25 4.14 1 5.87L12 16.86l-5.25 2.71 1-5.87L3.5 9.56l5.9-.86Z"/></svg>';

// Parse README.md into a tree: books (H1) → sections (H2/H3) → recipe links.
export function parseReadme(md) {
  const books = [];
  let book = null;
  let stack = [];

  for (const line of md.split(/\r?\n/)) {
    const h = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (h) {
      const level = h[1].length;
      const title = h[2].trim();
      if (level === 1) {
        book = { title, sections: [], links: [] };
        stack = [];
        if (!/^repo purpose$/i.test(title)) books.push(book);
      } else if (book) {
        const section = { title, sections: [], links: [] };
        while (stack.length && stack.at(-1).level >= level) stack.pop();
        (stack.length ? stack.at(-1).node.sections : book.sections).push(section);
        stack.push({ level, node: section });
      }
      continue;
    }
    if (!book) continue;
    const link = line.match(/\[([^\]]+)\]\(([^)\s]+)\)/);
    if (!link || /^https?:/i.test(link[2])) continue;
    const target = stack.length ? stack.at(-1).node : book;
    target.links.push({ title: link[1], path: link[2].replace(/^\.\//, "") });
  }
  return books;
}

function countRecipes(node) {
  return node.links.length + node.sections.reduce((n, s) => n + countRecipes(s), 0);
}

function renderNode(node, trail, entries) {
  const li = document.createElement("li");
  li.className = "nav-section";

  const row = document.createElement("div");
  row.className = "nav-row";
  const toggle = document.createElement("button");
  toggle.className = "nav-toggle";
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.innerHTML =
    CHEVRON +
    `<span class="nav-title"></span><span class="nav-count">${countRecipes(node)}</span>`;
  toggle.querySelector(".nav-title").textContent = node.title;
  row.append(toggle);
  li.append(row);

  const linkCrumbs = [...trail, node.title];
  if (countRecipes(node) > 0) {
    const children = document.createElement("div");
    children.className = "nav-children";
    const ul = document.createElement("ul");
    ul.className = "nav-list";

    for (const s of node.sections) ul.append(renderNode(s, linkCrumbs, entries));

    for (const link of node.links) {
      entries.set(link.path, { title: link.title, crumbs: linkCrumbs });
      const item = document.createElement("li");
      item.className = "nav-item";
      const a = document.createElement("a");
      a.className = "nav-link";
      a.dataset.path = link.path;
      a.href = "#/" + encodeURI(link.path);
      a.textContent = link.title;
      const star = document.createElement("button");
      star.type = "button";
      star.className = "nav-star";
      star.dataset.path = link.path;
      star.setAttribute("aria-pressed", "false");
      star.setAttribute("aria-label", `Toggle favorite: ${link.title}`);
      star.innerHTML = starIcon(false);
      item.append(a, star);
      ul.append(item);
    }
    children.append(ul);
    li.append(children);
  }
  return li;
}

// Render the sidebar and return a Map of recipe path → {title, crumbs}.
export function buildNav(books, sidebar) {
  const entries = new Map();
  const root = document.createElement("ul");
  root.className = "nav-list nav-root";

  for (const book of books) {
    const li = renderNode(book, [], entries);
    li.classList.add("open");
    li.querySelector(".nav-toggle").setAttribute("aria-expanded", "true");
    root.append(li);
  }

  sidebar.replaceChildren(root);
  sidebar.addEventListener("click", (e) => {
    const toggle = e.target.closest(".nav-toggle");
    if (!toggle) return;
    const open = toggle.closest(".nav-section").classList.toggle("open");
    toggle.setAttribute("aria-expanded", String(open));
  });
  return entries;
}

// Highlight the link for the current page and expand its ancestors.
export function setActiveNav(sidebar, path) {
  sidebar.querySelectorAll(".nav-link.active").forEach((a) => {
    a.classList.remove("active");
    a.removeAttribute("aria-current");
  });
  const link = sidebar.querySelector(`.nav-link[data-path="${CSS.escape(path)}"]`);
  if (!link) return;
  link.classList.add("active");
  link.setAttribute("aria-current", "page");
  let section = link.closest(".nav-section");
  while (section) {
    section.classList.add("open");
    section.querySelector(":scope > .nav-row > .nav-toggle")?.setAttribute("aria-expanded", "true");
    section = section.parentElement?.closest(".nav-section");
  }
  const navTop = sidebar.getBoundingClientRect().top;
  const linkBox = link.getBoundingClientRect();
  if (linkBox.top < navTop || linkBox.bottom > navTop + sidebar.clientHeight) {
    link.scrollIntoView({ block: "nearest" });
  }
}
