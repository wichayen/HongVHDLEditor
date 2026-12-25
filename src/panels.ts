import { api, Entry, Found } from "./api";
import { Item as Part } from "./scan";
import { el, fail, Item } from "./ui";
import { langOf } from "./words";

/** The panels around the editor: function list, folder, find in files. */

const LETTER: Record<string, string> = { entity: "E", architecture: "A", component: "C", process: "P", function: "ƒ", procedure: "ƒ", task: "T", package: "K", "package body": "K", module: "M", macromodule: "M", interface: "I", class: "C", instance: "U", generate: "G", block: "B", always: "P", always_ff: "P", always_comb: "P", always_latch: "P", initial: "P", final: "P" };

export function outlinePanel(root: HTMLElement, go: (from: number) => void) {
  const filter = el("input", { type: "search", placeholder: "Filter", "aria-label": "Filter the function list" }), list = el("div", { class: "list" });
  root.append(el("header", {}, el("strong", {}, "Function list")), filter, list);
  let items: Part[] = [], head = 0;
  const draw = () => {
    const q = filter.value.toLowerCase();
    list.replaceChildren(...items.filter((i) => `${i.kind} ${i.name}`.toLowerCase().includes(q)).map((i) => {
      const b = el("button", { type: "button", class: "entry", title: `${i.kind} ${i.name}`, onclick: () => go(i.from) }, el("span", { class: `kind k-${LETTER[i.kind] ?? "x"}` }, LETTER[i.kind] ?? "·"), el("span", { class: "name" }, i.name));
      b.style.paddingLeft = `${6 + (q ? 0 : i.depth * 14)}px`;
      b.dataset.from = String(i.from);
      return b;
    }));
    if (!items.length) list.append(el("div", { class: "muted pad" }, "Entities, modules, processes and instances show here."));
    mark();
  };
  const mark = () => {
    let on: HTMLElement | null = null;
    for (const b of list.querySelectorAll<HTMLElement>("[data-from]")) { b.classList.remove("on"); if (Number(b.dataset.from) <= head) on = b; }
    on?.classList.add("on");
    on?.scrollIntoView({ block: "nearest" });
  };
  filter.addEventListener("input", draw);
  return { show(next: Part[]) { items = next; draw(); }, at(pos: number) { head = pos; mark(); } };
}

export function folderPanel(root: HTMLElement, host: { open(path: string): void; menu(e: MouseEvent, items: (Item | null)[]): void; findIn(dir: string): void; changed(): void }) {
  let top = "";
  const opened = new Set<string>(), tree = el("div", { class: "list" }), title = el("strong", {});
  root.append(el("header", {}, title, el("button", { type: "button", class: "icon", title: "Refresh", "aria-label": "Refresh", onclick: () => refresh() }, "⟳"), el("button", { type: "button", class: "icon", title: "Close", "aria-label": "Close folder", onclick: () => { api_.close(); host.changed(); } }, "✕")), tree);
  const reveal = (path: string): Item => ({ label: "Show in Explorer", run: () => void api("reveal", { path }).catch(fail) });
  async function branch(dir: string, depth: number): Promise<HTMLElement[]> {
    const { entries } = await api<{ entries: Entry[] }>("list", { path: dir });
    const rows = await Promise.all(entries.map(async (e) => {
      const is = opened.has(e.path), row = el("button", { type: "button", class: `entry${e.dir ? " folder" : langOf(e.name) === "text" ? " other" : ""}`, title: e.path }, el("span", { class: "twist" }, e.dir ? (is ? "▾" : "▸") : ""), e.name);
      row.style.paddingLeft = `${4 + depth * 14}px`;
      row.addEventListener("click", () => { if (!e.dir) return host.open(e.path); if (is) opened.delete(e.path); else opened.add(e.path); void refresh(); });
      row.addEventListener("contextmenu", (m) => host.menu(m, e.dir ? [{ label: "Find in this folder …", run: () => host.findIn(e.path) }, reveal(e.path)] : [{ label: "Open", run: () => host.open(e.path) }, reveal(e.path)]));
      return e.dir && is ? [row, ...(await branch(e.path, depth + 1).catch(() => []))] : [row];
    }));
    return rows.flat();
  }
  let turn = 0;
  async function refresh(): Promise<void> {
    if (!top) return;
    const mine = ++turn, rows = await branch(top, 0);
    if (mine !== turn) return;
    const at = tree.scrollTop;
    tree.replaceChildren(...rows);
    tree.scrollTop = at;
  }
  const api_ = {
    path: () => top,
    async open(dir: string) { const was = top; top = dir; try { await refresh(); } catch (e) { top = was; throw e; } title.textContent = dir.replace(/^.*[\\/](?=.)/, ""); title.title = dir; root.hidden = false; },
    close() { top = ""; opened.clear(); root.hidden = true; },
    refresh: () => void refresh().catch(() => {}),
  };
  return api_;
}

export function findPanel(root: HTMLElement, host: { go(path: string, line: number, col: number, len: number): void; changed(): void }) {
  const field = (name: string, placeholder: string, value = "") => el("input", { name, placeholder, value, "aria-label": placeholder, spellcheck: "false" });
  const query = field("query", "Find in files"), filter = field("filter", "Files, such as *.vhd;*.sv"), dir = field("dir", "Folder");
  filter.value = "*.vhd;*.vhdl;*.v;*.vh;*.sv;*.svh";
  const box = (name: string, label: string, title: string) => { const i = el("input", { type: "checkbox", name }); return { i, l: el("label", { class: "check", title }, i, label) }; };
  const mcase = box("case", "Match case", "VHDL ignores case, Verilog does not"), word = box("word", "Whole word", ""), regex = box("regex", "Expression", ".NET regular expression");
  const go = el("button", { type: "submit", class: "primary" }, "Find all"), said = el("span", { class: "muted" }), list = el("div", { class: "list" });
  const browse = el("button", { type: "button", title: "Choose a folder", onclick: () => void api<{ path: string }>("folder", { dir: dir.value }).then((r) => { if (r.path) dir.value = r.path; }, fail) }, "…");
  const form = el("form", {}, query, filter, dir, browse, mcase.l, word.l, regex.l, go, said, el("span", { class: "grow" }), el("button", { type: "button", class: "icon", title: "Close", "aria-label": "Close find in files", onclick: () => { root.hidden = true; } }, "✕"));
  root.append(form, list);
  root.addEventListener("keydown", (e) => { if (e.key === "Escape") root.hidden = true; });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!query.value) return;
    if (!dir.value) { fail("Choose a folder to search in"); return; }
    go.disabled = true; said.textContent = "Searching …"; host.changed();
    try {
      const r = await api<Found>("find", { query: query.value, filter: filter.value, dir: dir.value, case: mcase.i.checked, word: word.i.checked, regex: regex.i.checked });
      said.textContent = `${r.hits}${r.more ? " or more" : ""} lines in ${r.files.length} of ${r.searched} files${r.skipped ? ` · ${r.skipped} not readable` : ""}`;
      const base = dir.value.replace(/[\\/]+$/, "").length + 1;
      list.replaceChildren(...r.files.map((f) => el("details", { open: true }, el("summary", { title: f.path }, f.path.slice(base), el("span", { class: "muted" }, ` ${f.hits.length}`)),
        ...f.hits.map((h) => el("button", { type: "button", class: "hit", onclick: () => host.go(f.path, h.line, h.col, h.len) }, el("span", { class: "num" }, String(h.line)), h.text.slice(0, h.at), el("mark", {}, h.text.slice(h.at, h.at + h.len)), h.text.slice(h.at + h.len))))));
    } catch (x) { said.textContent = ""; fail(x); }
    finally { go.disabled = false; }
  });
  return {
    open(o: { query?: string; dir?: string }) { root.hidden = false; if (o.query) query.value = o.query; if (o.dir) dir.value = o.dir; query.select(); },
    dir: () => dir.value,
    kept: () => ({ query: query.value, filter: filter.value, dir: dir.value, case: mcase.i.checked, word: word.i.checked, regex: regex.i.checked }),
    restore(s: Record<string, unknown>) { for (const i of [query, filter, dir]) if (typeof s[i.name] === "string") i.value = s[i.name] as string; for (const i of [mcase.i, word.i, regex.i]) i.checked = !!s[i.name]; },
  };
}
