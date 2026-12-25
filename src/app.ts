import { redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { EditorState, StateEffect, Text, TransactionSpec } from "@codemirror/state";
import { Command, EditorView } from "@codemirror/view";
import { TEMPLATE } from "obsidian-wavedrom-timing-editor/src/templates";
import { api, FileText } from "./api";
import { Block, newBlock, writeBody } from "./blocks";
import { allSources, EditBlock } from "./diagrams";
import * as ed from "./editor";
import { DEFAULTS, Settings } from "./editor";
import { freshOutline, outlineField, read, setOutline } from "./language";
import { findPanel, folderPanel, outlinePanel } from "./panels";
import { instance } from "./scan";
import { openTiming } from "./timing";
import { ask, el, fail, Item, menu, menuOpen, toast } from "./ui";
import { Lang, langOf, LANG_NAMES } from "./words";

/* ---------- Tabs ---------- */

interface Doc {
  id: number; path: string; name: string; lang: Lang; encoding: string; eol: string;
  /** What is in the file, to know whether there is something to save. */
  stamp: string | null; saved: Text; savedAs: string;
  state: EditorState; scroll?: StateEffect<unknown>;
  /** The file changed or went away while there is unsaved work here. */
  notice?: "changed" | "gone";
}
interface Kept { path: string; name: string; lang: Lang; encoding: string; eol: string; stamp: string | null; text?: string; head: number; marks: number[] }
interface Session { version: 1 | 2; tabs: Kept[]; active: number; folder: string; recent: string[]; settings: Settings; find?: Record<string, unknown> }

const $ = (id: string) => document.getElementById(id)!;
const ENCODINGS: [string, string][] = [["utf-8", "UTF-8"], ["utf-8-bom", "UTF-8 with BOM"], ["utf-16le", "UTF-16 LE"], ["utf-16be", "UTF-16 BE"], ["windows-874", "Thai (Windows-874)"], ["windows-1252", "Western (Windows-1252)"], ["shift_jis", "Japanese (Shift-JIS)"], ["iso-8859-1", "Latin-1 (ISO-8859-1)"]];
const EOLS: [string, string][] = [["\r\n", "Windows (CR LF)"], ["\n", "Unix (LF)"], ["\r", "Macintosh (CR)"]];
const label = (list: [string, string][], v: string) => list.find(([k]) => k === v)?.[1] ?? v;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const parent = (p: string) => p.replace(/[\\/][^\\/]*$/, "");

let docs: Doc[] = [], active: Doc, serial = 0, settings: Settings = { ...DEFAULTS }, recent: string[] = [], closed: Kept[] = [], busy = false;
const format = (d: Doc) => `${d.encoding} ${d.eol}`;
const dirty = (d: Doc) => format(d) !== d.savedAs || !d.state.doc.eq(d.saved) || d.notice === "gone";
const blank = (d: Doc) => !d.path && !dirty(d) && !d.state.doc.length;
const textOf = (d: Doc) => d.state.doc.toString();

const editBlock: EditBlock = (v, b) => { void editDiagram(v, b); };
const listener = EditorView.updateListener.of((u) => {
  if (!active || u.view !== view) return;
  const before = dirty(active);
  active.state = u.state;
  if (u.docChanged) { keep(); if (dirty(active) !== before) drawTabs(); }
  if (u.docChanged || u.selectionSet) { drawStatus(); outline.at(u.state.selection.main.head); }
  const o = u.state.field(outlineField, false);
  if (o !== u.startState.field(outlineField, false) && !o?.stale) outline.show(o?.items ?? []);
});
const makeState = (text: string, lang: Lang) => ed.createState(text, lang, settings, editBlock, listener);

const view = new EditorView({ parent: $("editor") });
const outline = outlinePanel($("outline"), (from) => ed.goTo(view, from));
const folder = folderPanel($("folder"), { open: (p) => void open([p]), menu: (e, items) => popup(e, items), findIn: (dir) => finder.open({ dir }), changed: () => keep() });
const finder = findPanel($("results"), { go: (p, line, col, len) => void open([p], { line, col, len }), changed: () => keep() });
const popup = (e: MouseEvent, items: (Item | null)[]) => { e.preventDefault(); menu(items, e.clientX, e.clientY); };

function untitled(text = "", lang: Lang = "vhdl"): Doc {
  let n = 1;
  while (docs.some((d) => d.name === `new ${n}`)) n++;
  const state = makeState(text, lang);
  return { id: ++serial, path: "", name: `new ${n}`, lang, encoding: "utf-8", eol: "\r\n", stamp: null, saved: Text.empty, savedAs: "utf-8 \r\n", state };
}
function fromFile(f: FileText): Doc {
  const lang = langOf(f.name), state = makeState(f.text, lang), eol = f.eol || "\r\n";
  return { id: ++serial, path: f.path, name: f.name, lang, encoding: f.encoding, eol, stamp: f.stamp, saved: state.doc, savedAs: `${f.encoding} ${eol}`, state };
}
function activate(d: Doc, focus = true): void {
  if (d !== active) {
    if (active) active.scroll = view.scrollSnapshot();
    active = d;
    view.setState(d.state);
    if (d.scroll) view.dispatch({ effects: d.scroll });
    const o = d.state.field(outlineField, false);
    outline.show(o?.items ?? []);
    outline.at(d.state.selection.main.head);
    keep();
  }
  drawTabs(); drawStatus(); drawBanner();
  if (focus) view.focus();
}
function add(d: Doc): Doc { docs.splice(active ? docs.indexOf(active) + 1 : docs.length, 0, d); return d; }

async function open(paths: string[], at: { line?: number; col?: number; len?: number } = {}): Promise<void> {
  let last: Doc | undefined;
  for (const p of paths) try {
    let d = docs.find((x) => x.path && same(x.path, p));
    if (!d) {
      const f = await api<FileText>("read", { path: p });
      // Two starts may ask for one file at the same time.
      d = docs.find((x) => x.path && same(x.path, f.path));
      if (!d) {
        if (f.missing) { d = untitled("", langOf(f.name)); Object.assign(d, { path: f.path, name: f.name }); toast(`${f.name} does not exist yet; saving creates it`); }
        else {
          d = fromFile(f);
          if (f.mixed) toast(`${f.name} mixes line ends. Saving writes ${label(EOLS, d.eol)} everywhere.`);
        }
        const empty = docs.length === 1 && blank(docs[0]) ? docs[0] : null;
        add(d);
        if (empty) docs.splice(docs.indexOf(empty), 1);
      }
      recent = [d.path, ...recent.filter((r) => !same(r, d!.path))].slice(0, 15);
    }
    last = d;
  } catch (e) { fail(new Error(`${p}: ${(e as Error).message}`)); }
  if (!last) return;
  activate(last);
  if (at.line) { const l = view.state.doc.line(Math.min(at.line, view.state.doc.lines)), from = Math.min(l.to, l.from + (at.col ?? 0)); ed.goTo(view, from, Math.min(l.to, from + (at.len ?? 0))); }
}

/** Save a tab. False: cancelled, or it failed. */
async function save(d = active, as = false): Promise<boolean> {
  const doc = d.state.doc, was = format(d);
  const name = d.path || /\./.test(d.name) ? d.name : `${freshOutline(d.state, d.lang).units[0]?.name ?? d.name}.${{ vhdl: "vhd", verilog: "v", systemverilog: "sv", text: "txt" }[d.lang]}`;
  const send = (more: object = {}) => api<{ conflict?: boolean; cancelled?: boolean; lossy?: string; path: string; name: string; stamp: string }>("save", { path: d.path, name, dir: folder.path() || parent(recent[0] ?? ""), as, text: doc.toString(), encoding: d.encoding, eol: d.eol, stamp: d.stamp, ...more });
  try {
    let r = await send();
    if (r.conflict) {
      const a = await ask(`${d.name} was changed by another program`, "Its newer content would be lost.", [["over", "Overwrite"], ["load", "Load the file instead"]]);
      if (a === "load") await reload(d);
      if (a !== "over") return false;
      r = await send({ force: true });
    }
    if (r.lossy) {
      const a = await ask(`"${r.lossy}" does not exist in ${label(ENCODINGS, d.encoding)}`, "Save the file as UTF-8 to keep every character.", [["utf", "Save as UTF-8"]]);
      if (!a) return false;
      d.encoding = "utf-8";
      return await write(await send({ path: r.path, as: false, encoding: "utf-8", force: true }));
    }
    return await write(r);
  } catch (e) { fail(e); return false; }

  async function write(r: { cancelled?: boolean; path: string; name: string; stamp: string }): Promise<boolean> {
    if (r.cancelled) return false;
    // Another tab may show the file which was just written over.
    if (!same(r.path, d.path)) for (const o of docs.filter((x) => x !== d && x.path && same(x.path, r.path))) remove(o);
    const lang = d.path && same(r.path, d.path) ? d.lang : langOf(r.name) === "text" && !d.path ? d.lang : langOf(r.name);
    Object.assign(d, { path: r.path, name: r.name, stamp: r.stamp, saved: doc, savedAs: d.encoding === was.split(" ")[0] ? was : format(d), notice: undefined });
    if (lang !== d.lang) setLanguage(d, lang);
    recent = [d.path, ...recent.filter((x) => !same(x, d.path))].slice(0, 15);
    drawTabs(); drawStatus(); drawBanner(); keep(); folder.refresh();
    return true;
  }
}
async function saveAll(): Promise<void> { for (const d of [...docs]) if (dirty(d) && !(await save(d))) break; }

function change(d: Doc, spec: TransactionSpec): void {
  if (d === active) view.dispatch(spec); else d.state = d.state.update(spec).state;
}
async function reload(d: Doc, encoding = ""): Promise<void> {
  if (!d.path) return;
  const f = await api<FileText>("read", { path: d.path, encoding });
  if (f.missing) throw new Error(`${d.name} does not exist any more`);
  const eol = f.eol || d.eol;
  change(d, { changes: difference(d, f.text) });
  Object.assign(d, { encoding: f.encoding, eol, stamp: f.stamp, saved: d.state.doc, savedAs: `${f.encoding} ${eol}`, notice: undefined });
  drawTabs(); drawStatus(); drawBanner(); keep();
}
const difference = (d: Doc, text: string) => ed.difference(textOf(d), text);

function remove(d: Doc): void {
  const i = docs.indexOf(d);
  if (i < 0) return;
  if (!blank(d)) closed = [...closed.slice(-19), keptOf(d)];
  docs.splice(i, 1);
  if (!docs.length) docs.push(untitled());
  if (d === active) activate(docs[Math.min(i, docs.length - 1)]); else drawTabs();
  keep();
}
async function close(list: Doc[]): Promise<void> {
  for (const d of list) {
    if (dirty(d)) {
      activate(d);
      const a = await ask(`Save changes to ${d.name}?`, d.path || "It has not been saved to a file yet.", [["save", "Save"], ["no", "Don't save"]]);
      if (!a || (a === "save" && !(await save(d)))) return;
    }
    remove(d);
  }
}
async function reopen(): Promise<void> {
  const k = closed.pop();
  if (!k) return;
  if (k.path && k.text === undefined) return open([k.path]);
  const d = await restore(k);
  if (d) activate(add(d));
}
function setLanguage(d: Doc, lang: Lang): void {
  d.lang = lang;
  change(d, { effects: ed.languageEffect(lang) });
  // The structure was read by the rules of the other language.
  if (lang !== "text") change(d, { effects: setOutline.of(read(d.state, lang)) });
  if (d === active) outline.show(d.state.field(outlineField, false)?.items ?? []);
  drawStatus(); keep();
}
function setSettings(next: Partial<Settings>): void {
  settings = { ...settings, ...next };
  for (const d of docs) change(d, { effects: ed.settingsEffects(settings, editBlock) });
  applyLook(); keep();
}
function applyLook(): void {
  document.body.className = settings.dark ? "theme-dark" : "theme-light";
  $("outline").hidden = !settings.outline;
  drawToolbar();
}

/* ---------- Diagrams ---------- */

/** The same block in the text as it is now. */
const blockNow = (b: Block) => freshOutline(view.state, active.lang).blocks.find((x) => x.kind === b.kind && x.body === b.body && Math.abs(x.from - b.from) < 1) ?? null;

async function editDiagram(v: EditorView, b: Block): Promise<void> {
  if (busy) return;
  const d = active;
  let body = b.body, from = b.from;
  busy = true;
  try {
    await openTiming(`WaveDrom · ${d.name} line ${v.state.doc.lineAt(b.from).number}`, body.trim() ? body : TEMPLATE, (value, file) => {
      const now = blockNow({ ...b, body, from });
      if (!now) throw new Error("The diagram is not in the file any more. Copy its code from the Code view.");
      v.dispatch({ changes: { from: now.bodyFrom, to: now.bodyTo, insert: writeBody(now, value) }, userEvent: "input" });
      // Read it again at once: the picture follows, and the next save finds it.
      v.dispatch({ effects: setOutline.of(read(v.state, d.lang)) });
      const next = v.state.field(outlineField).blocks.find((x) => x.from === from);
      if (next) body = next.body;
      if (file) void save(d);
    }, !body.trim());
  } finally { busy = false; view.focus(); }
}
function insertDiagram(kind: Block["kind"]): void {
  if (active.lang === "text") return toast("Diagrams go into the comments of VHDL, Verilog and SystemVerilog files");
  const s = view.state, line = s.doc.lineAt(s.selection.main.head), empty = !line.text.trim();
  // Not in the middle of another diagram.
  if (freshOutline(s, active.lang).blocks.some((b) => b.from <= line.from && line.from <= b.to)) return toast("The cursor is in a diagram. Put it on another line first.");
  const indent = /^\s*/.exec(line.text)![0], put = (body: string) => {
    const text = newBlock(kind, body, active.lang, indent), from = empty ? line.from : line.to, start = from + (empty ? 0 : 1);
    // Mermaid is edited as text, so the cursor goes into it; of WaveDrom the picture shows.
    const anchor = start + (kind === "mermaid" ? text.indexOf("\n") : text.length) + 1;
    view.dispatch({ changes: { from, to: line.to, insert: (empty ? "" : "\n") + text + (empty && line.number < s.doc.lines ? "" : "\n") }, selection: { anchor }, scrollIntoView: true, userEvent: "input" });
    view.dispatch({ effects: setOutline.of(read(view.state, active.lang)) });
  };
  if (kind === "mermaid") { put("stateDiagram-v2\n  [*] --> IDLE\n  IDLE --> RUN : start\n  RUN --> IDLE : done"); view.focus(); return; }
  if (busy) return;
  busy = true;
  let inserted: Block | null = null;
  const d = active;
  void openTiming(`New WaveDrom diagram · ${d.name}`, TEMPLATE, (value, file) => {
    if (!inserted) put(value);
    else { const now = blockNow(inserted); if (!now) throw new Error("The diagram is not in the file any more"); view.dispatch({ changes: { from: now.bodyFrom, to: now.bodyTo, insert: writeBody(now, value) }, userEvent: "input" }); view.dispatch({ effects: setOutline.of(read(view.state, d.lang)) }); }
    const at = inserted?.from ?? (empty ? line.from : line.to + 1);
    inserted = view.state.field(outlineField).blocks.find((b) => b.from === at) ?? null;
    if (file) void save(d);
  }, true).finally(() => { busy = false; view.focus(); });
}
const sources = (hide: boolean) => { if (active.lang !== "text" && settings.diagrams) allSources(view, freshOutline(view.state, active.lang).blocks, hide); view.focus(); };

/* ---------- Tools ---------- */

async function copyText(text: string, what: string): Promise<void> { try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch (e) { fail(e); } }
function copyInstance(): void {
  const units = freshOutline(view.state, active.lang).units, at = view.state.selection.main.head;
  const u = units.findLast((x) => x.from <= at && at <= x.to) ?? units.find((x) => x.ports.length) ?? units[0];
  if (!u) return toast("There is no entity or module in this file");
  void copyText(instance(u), `Instance of ${u.name}`);
}
async function columnEditor(): Promise<void> {
  if (view.state.selection.ranges.length < 2) return toast("Select a column first: Alt + drag, or Alt+Shift+Up / Down");
  const text = el("input", { name: "text" }), field = (name: string, value: string) => el("input", { name, value, type: "number", step: "1" }), start = field("start", "0"), step = field("step", "1");
  const base = el("select", {}, el("option", { value: "10" }, "Decimal"), el("option", { value: "16" }, "Hexadecimal"), el("option", { value: "2" }, "Binary"), el("option", { value: "8" }, "Octal")), zeros = el("input", { type: "checkbox" });
  const a = await ask("Column editor", [el("label", {}, "Text at every cursor", text), el("div", { class: "or" }, "or, with no text, numbers"), el("div", { class: "row" }, el("label", {}, "Start", start), el("label", {}, "Step", step), el("label", {}, "Format", base)), el("label", { class: "check" }, zeros, "Leading zeros")], [["ok", "Insert"]], () => text.focus());
  if (a) ed.fillColumn(view, text.value ? { text: text.value } : { start: Math.trunc(Number(start.value)) || 0, step: Math.trunc(Number(step.value)) || 0, base: Number(base.value) as 2 | 8 | 10 | 16, zeros: zeros.checked });
  view.focus();
}
async function about(): Promise<void> {
  const v = await api<{ version: string; commit?: string; dirty?: boolean; built?: string }>("version");
  await ask("HongVHDLEditor", [`Version ${v.version}`, v.commit ? ` · ${v.commit}${v.dirty ? " with local changes" : ""}` : "", v.built ? ` · built ${v.built}` : "", el("p", {}, "An editor for VHDL, Verilog and SystemVerilog, with WaveDrom and Mermaid diagrams in comments."), el("p", { class: "muted" }, "Uses CodeMirror, WaveDrom, JSON5 and Mermaid (MIT licence).")], [["ok", "OK"]]);
}

/* ---------- Menus ---------- */

const run = (c: Command) => () => { c(view); view.focus(); };
const setFormat = (part: { encoding?: string; eol?: string }) => { Object.assign(active, part); drawTabs(); drawStatus(); keep(); };
const openDialog = async () => { try { await open((await api<{ paths: string[] }>("open", { dir: active.path ? parent(active.path) : folder.path() })).paths); } catch (e) { fail(e); } };
const openFolder = async () => { try { const { path } = await api<{ path: string }>("folder", { dir: folder.path() || (active.path ? parent(active.path) : "") }); if (path) { await folder.open(path); drawToolbar(); keep(); } } catch (e) { fail(e); } };
/** A new tab is in the language of the one before it. */
const newLang = (): Lang => (active.lang === "text" ? "vhdl" : active.lang);
const newTab = (lang: Lang) => activate(add(untitled("", lang)));
const askReload = async () => {
  if (!active.path) return;
  if (dirty(active) && !(await ask(`Reload ${active.name}?`, "Your unsaved changes are replaced by the file. Undo brings them back.", [["ok", "Reload"]]))) return;
  try { await reload(active); toast("Reloaded"); } catch (e) { fail(e); }
};
const reopenAs = async (encoding: string) => {
  if (dirty(active) && !(await ask(`Read ${active.name} again?`, "Your unsaved changes are replaced by the file.", [["ok", "Read again"]]))) return;
  try { await reload(active, encoding); } catch (e) { fail(e); }
};
const zoom = (by: number) => setSettings({ size: by ? Math.min(40, Math.max(7, settings.size + by)) : DEFAULTS.size });
const nextTab = (by: number) => activate(docs[(docs.indexOf(active) + by + docs.length) % docs.length]);

const langItems = (): Item[] => (Object.keys(LANG_NAMES) as Lang[]).map((l) => ({ label: LANG_NAMES[l], checked: active.lang === l, run: () => setLanguage(active, l) }));
const eolItems = (): Item[] => EOLS.map(([k, v]) => ({ label: v, checked: active.eol === k, run: () => setFormat({ eol: k }) }));
const encodingItems = (): (Item | null)[] => [
  { label: "Read the file again as", disabled: !active.path, items: ENCODINGS.map(([k, v]) => ({ label: v, checked: active.encoding === k, run: () => void reopenAs(k) })) },
  { label: "Save it as", items: ENCODINGS.map(([k, v]) => ({ label: v, checked: active.encoding === k, run: () => setFormat({ encoding: k }) })) },
];
const tabItems = (d: Doc): (Item | null)[] => [
  { label: "Close", key: "Ctrl+W", run: () => void close([d]) }, { label: "Close others", disabled: docs.length < 2, run: () => void close(docs.filter((x) => x !== d)) },
  { label: "Close to the right", disabled: d === docs[docs.length - 1], run: () => void close(docs.slice(docs.indexOf(d) + 1)) }, null,
  { label: "Save", key: "Ctrl+S", run: () => void save(d) }, { label: "Show in Explorer", disabled: !d.path, run: () => void api("reveal", { path: d.path }).catch(fail) },
  { label: "Copy path", disabled: !d.path, run: () => void copyText(d.path, "Path") },
];
const MENUS: [string, () => (Item | null)[]][] = [
  ["File", () => [
    { label: "New", items: (["vhdl", "verilog", "systemverilog", "text"] as Lang[]).map((l) => ({ label: LANG_NAMES[l], key: l === newLang() ? "Ctrl+N" : "", run: () => newTab(l) })) },
    { label: "Open …", key: "Ctrl+O", run: () => void openDialog() }, { label: "Open folder as workspace …", run: () => void openFolder() },
    { label: "Recent files", disabled: !recent.length, items: recent.map((p) => ({ label: p, run: () => void open([p]) })) }, { label: "Reopen closed tab", key: "Ctrl+Shift+T", disabled: !closed.length, run: () => void reopen() }, null,
    { label: "Save", key: "Ctrl+S", run: () => void save() }, { label: "Save as …", key: "Ctrl+Alt+S", run: () => void save(active, true) }, { label: "Save all", key: "Ctrl+Shift+S", run: () => void saveAll() },
    { label: "Reload from disk", key: "Ctrl+R", disabled: !active.path, run: () => void askReload() }, null,
    { label: "Show in Explorer", disabled: !active.path, run: () => void api("reveal", { path: active.path }).catch(fail) }, null, { label: "Close", key: "Ctrl+W", run: () => void close([active]) }, { label: "Close all", run: () => void close([...docs]) },
  ]],
  ["Edit", () => [
    { label: "Undo", key: "Ctrl+Z", disabled: !undoDepth(view.state), run: run(undo) }, { label: "Redo", key: "Ctrl+Y", disabled: !redoDepth(view.state), run: run(redo) }, null,
    { label: "Toggle comment", key: "Ctrl+Q", run: run(ed.toggleComment) }, { label: "Toggle block comment", key: "Ctrl+Shift+Q", run: run(ed.toggleBlockComment) },
    { label: "Duplicate line or selection", key: "Ctrl+D", run: run(ed.duplicate) }, { label: "UPPER CASE", key: "Ctrl+Shift+U", run: run(ed.upper) }, { label: "lower case", key: "Ctrl+U", run: run(ed.lower) }, null,
    { label: "Align operators", key: "Ctrl+Shift+A", run: run(ed.alignLines(active.lang)) }, { label: "Column editor …", key: "Alt+C", run: () => void columnEditor() },
    { label: "Trim trailing spaces", run: run(ed.trimLines) }, { label: "Tabs to spaces", run: run(ed.untab) }, { label: "Sort selected lines", disabled: view.state.selection.main.empty, run: run(ed.sortLines) }, null,
    { label: "Copy as instance", key: "Ctrl+Shift+I", disabled: active.lang === "text", run: copyInstance },
    { label: "Line ends", items: eolItems() },
  ]],
  ["Search", () => [
    { label: "Find …", key: "Ctrl+F", run: () => ed.find(false)(view) }, { label: "Replace …", key: "Ctrl+H", run: () => ed.find(true)(view) }, { label: "Find in files …", key: "Ctrl+Shift+F", run: findFiles }, null,
    { label: "Go to line …", key: "Ctrl+G", run: () => ed.gotoLine(view) }, { label: "Go to matching bracket", key: "Ctrl+B", run: run(ed.cursorMatchingBracket) }, null,
    { label: "Toggle bookmark", key: "Ctrl+F2", run: run(ed.toggleBookmark) }, { label: "Next bookmark", key: "F2", run: run(ed.nextBookmark) }, { label: "Previous bookmark", key: "Shift+F2", run: run(ed.previousBookmark) },
  ]],
  ["View", () => [
    { label: "Function list", checked: settings.outline, run: () => setSettings({ outline: !settings.outline }) }, { label: "Folder as workspace", checked: !$("folder").hidden, run: () => (folder.path() ? (folder.close(), drawToolbar(), keep()) : void openFolder()) }, null,
    { label: "Fold all", key: "Alt+0", run: run(ed.foldAll) }, { label: "Unfold all", key: "Alt+Shift+0", run: run(ed.unfoldAll) }, null,
    { label: "Word wrap", checked: settings.wrap, run: () => setSettings({ wrap: !settings.wrap }) }, { label: "Show spaces and tabs", checked: settings.whitespace, run: () => setSettings({ whitespace: !settings.whitespace }) },
    { label: "Indent with", items: [...[2, 3, 4, 8].map((n) => ({ label: `${n} spaces`, checked: settings.spaces && settings.tab === n, run: () => setSettings({ tab: n, spaces: true }) })), null, ...[2, 4, 8].map((n) => ({ label: `Tab, ${n} wide`, checked: !settings.spaces && settings.tab === n, run: () => setSettings({ tab: n, spaces: false }) }))] }, null,
    { label: "Zoom in", key: "Ctrl+=", run: () => zoom(1) }, { label: "Zoom out", key: "Ctrl+-", run: () => zoom(-1) }, { label: "Reset zoom", key: "Ctrl+0", run: () => zoom(0) }, { label: "Dark theme", checked: settings.dark, run: () => setSettings({ dark: !settings.dark }) },
  ]],
  ["Diagram", () => [
    { label: "Insert WaveDrom …", key: "Ctrl+Alt+W", run: () => insertDiagram("wavedrom") }, { label: "Insert Mermaid", key: "Ctrl+Alt+M", run: () => insertDiagram("mermaid") },
    { label: "Edit the WaveDrom at the cursor …", key: "Ctrl+E", run: editHere }, null,
    { label: "Show diagrams", checked: settings.diagrams, run: () => setSettings({ diagrams: !settings.diagrams }) }, { label: "Hide the source of all diagrams", run: () => sources(true) }, { label: "Show the source of all diagrams", run: () => sources(false) },
  ]],
  ["Encoding", encodingItems], ["Language", langItems], ["Help", () => [{ label: "About", run: () => void about().catch(fail) }]],
];
function editHere(): void {
  const at = view.state.selection.main.head, b = freshOutline(view.state, active.lang).blocks.find((x) => x.kind === "wavedrom" && x.from <= at && at <= x.to);
  if (b) void editDiagram(view, b); else toast("The cursor is not in a WaveDrom comment");
}
function findFiles(): void {
  const s = view.state.selection.main, query = s.empty || view.state.doc.lineAt(s.from).to < s.to ? undefined : view.state.sliceDoc(s.from, s.to);
  finder.open({ query, dir: finder.dir() || folder.path() || (active.path ? parent(active.path) : "") });
}
function drawMenubar(): void {
  const bar = $("menubar"), buttons = MENUS.map(([name], i) => {
    const b = el("button", { type: "button", role: "menuitem" }, name);
    // Before the menu closes itself, so a second press closes it for good.
    let was = false;
    b.addEventListener("pointerdown", (e) => { was = b.classList.contains("on"); e.preventDefault(); });
    b.addEventListener("click", () => { if (was) was = false; else show(i); });
    b.addEventListener("pointerenter", () => { if (menuOpen() && bar.querySelector(".on") && !b.classList.contains("on")) show(i); });
    return b;
  });
  const show = (i: number) => {
    const b = buttons[i], r = b.getBoundingClientRect();
    menu(MENUS[i][1](), r.left, r.bottom, { closed: () => b.classList.remove("on"), step: (dir) => show((i + dir + MENUS.length) % MENUS.length) });
    b.classList.add("on");
  };
  bar.replaceChildren(...buttons);
}
const ICONS: Record<string, string> = {
  new: "M4 2h5l3 3v9H4zM9 2v3h3", open: "M2 4h4l1.5 2H14v7H2z", save: "M3 3h8l2 2v8H3zM5 3v4h5V3M5 13V9h6v4", all: "M2 5h7l2 2v7H2zM5 5V2h7l2 2v7h-3", undo: "M6 3 3 6l3 3M3 6h6a3.5 3.5 0 0 1 0 7H6", redo: "M10 3l3 3-3 3M13 6H7a3.5 3.5 0 0 0 0 7h3",
  find: "M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM10 10l4 4", files: "M3 2h6l3 3v3M3 2v11h4M10 8.5a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6zM12 12.5l2 2", comment: "M2 3h12v8H7l-3 3v-3H2zM5 6h6M5 8.5h4", wave: "M1 11h3V5h4v6h4V5h3", state: "M2 3h5v4H2zM9 10h5v4H9zM4.5 7v5H9", tree: "M2 3h5M4 3v9h4M4 7.500h4M9 7.500h4M9 12h4", list: "M3 4h1M6 4h7M3 8h1M6 8h7M3 12h1M6 12h7", wrap: "M2 4h12M2 8h9a2 2 0 0 1 0 4H8M9.500 10.500 8 12l1.500 1.500M2 12h3", theme: "M8 2a6 6 0 1 0 0 12zM8 2a6 6 0 0 1 0 12", align: "M2 4h3M7 4h7M2 8h5M9 8h5M2 12h2M6 12h8",
};
function icon(name: string): SVGElement {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"), p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  for (const [k, v] of Object.entries({ viewBox: "0 0 16 16", width: 18, height: 18, fill: "none", stroke: "currentColor", "stroke-width": 1.3, "stroke-linejoin": "round", "stroke-linecap": "round", "aria-hidden": true })) s.setAttribute(k, String(v));
  p.setAttribute("d", ICONS[name]); s.append(p);
  return s;
}
function drawToolbar(): void {
  const b = (name: string, title: string, go: () => void, on?: boolean) => el("button", { type: "button", title, "aria-label": title, class: on ? "on" : "", onmousedown: (e: Event) => e.preventDefault(), onclick: go }, icon(name)), gap = () => el("span", { class: "gap" });
  $("toolbar").replaceChildren(
    b("new", "New (Ctrl+N)", () => newTab(newLang())), b("open", "Open (Ctrl+O)", () => void openDialog()), b("save", "Save (Ctrl+S)", () => void save()), b("all", "Save all (Ctrl+Shift+S)", () => void saveAll()), gap(),
    b("undo", "Undo (Ctrl+Z)", run(undo)), b("redo", "Redo (Ctrl+Y)", run(redo)), gap(), b("find", "Find and replace (Ctrl+F)", () => ed.find(false)(view)), b("files", "Find in files (Ctrl+Shift+F)", findFiles), gap(),
    b("comment", "Toggle comment (Ctrl+Q)", run(ed.toggleComment)), b("align", "Align operators of the selected lines (Ctrl+Shift+A)", () => run(ed.alignLines(active.lang))()), gap(),
    b("wave", "Insert WaveDrom diagram (Ctrl+Alt+W)", () => insertDiagram("wavedrom")), b("state", "Insert Mermaid diagram (Ctrl+Alt+M)", () => insertDiagram("mermaid")), gap(),
    b("tree", "Folder as workspace", () => { if (folder.path()) { folder.close(); drawToolbar(); keep(); } else void openFolder(); }, !$("folder").hidden), b("list", "Function list", () => setSettings({ outline: !settings.outline }), settings.outline), b("wrap", "Word wrap", () => setSettings({ wrap: !settings.wrap }), settings.wrap), b("theme", "Light or dark theme", () => setSettings({ dark: !settings.dark })),
  );
}

/* ---------- Drawing ---------- */

let dragged: Doc | null = null;
function drawTabs(): void {
  const bar = $("tabs");
  bar.replaceChildren(...docs.map((d) => {
    const mod = dirty(d);
    const t = el("div", { class: `tab${d === active ? " active" : ""}${mod ? " dirty" : ""}`, role: "tab", "aria-selected": String(d === active), title: d.path || d.name, draggable: "true" }, el("span", { class: "dot", title: mod ? "Not saved" : "" }), el("span", {}, d.name),
      el("button", { type: "button", class: "icon", title: "Close (Ctrl+W)", "aria-label": `Close ${d.name}`, onclick: (e: Event) => { e.stopPropagation(); void close([d]); } }, "✕"));
    t.addEventListener("mousedown", (e) => { if (e.button === 0 && !(e.target as Element).closest("button")) activate(d, false); if (e.button === 1) e.preventDefault(); });
    t.addEventListener("click", () => view.focus());
    t.addEventListener("auxclick", (e) => { if (e.button === 1) void close([d]); });
    t.addEventListener("contextmenu", (e) => popup(e, tabItems(d)));
    t.addEventListener("dragstart", (e) => { dragged = d; e.dataTransfer!.setData("text/x-tab", ""); });
    t.addEventListener("dragover", (e) => { if (dragged) e.preventDefault(); });
    t.addEventListener("drop", (e) => { if (!dragged || dragged === d) return; e.preventDefault(); const to = docs.indexOf(d); docs.splice(docs.indexOf(dragged), 1); docs.splice(to, 0, dragged); dragged = null; drawTabs(); keep(); });
    t.addEventListener("dragend", () => { dragged = null; });
    return t;
  }));
  bar.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  document.title = `${dirty(active) ? "*" : ""}${active.path || active.name} - HongVHDLEditor`;
}
function drawStatus(): void {
  const s = view.state, r = s.selection.main, line = s.doc.lineAt(r.head), n = s.selection.ranges.length, chosen = s.selection.ranges.reduce((a, x) => a + x.to - x.from, 0);
  let col = 1;
  for (const c of line.text.slice(0, r.head - line.from)) col += c === "\t" ? s.tabSize - ((col - 1) % s.tabSize) : 1;
  const button = (text: string, title: string, items: () => (Item | null)[]) => el("button", { type: "button", title, onclick: (e: Event) => { const b = (e.currentTarget as Element).getBoundingClientRect(); menu(items(), b.left, b.top - 8 - items().length * 27); } }, text);
  $("status").replaceChildren(button(LANG_NAMES[active.lang], "Language", langItems), el("span", { class: "grow" }), el("span", {}, `length ${s.doc.length.toLocaleString("en")}   lines ${s.doc.lines.toLocaleString("en")}`),
    el("span", { class: "place" }, `Ln ${line.number}   Col ${col}${chosen ? `   Sel ${chosen}` : ""}${n > 1 ? `   ${n} cursors` : ""}`), button(label(EOLS, active.eol), "Line ends", eolItems), button(label(ENCODINGS, active.encoding), "Encoding", encodingItems));
}
function drawBanner(): void {
  const b = $("banner"), n = active.notice;
  b.hidden = !n;
  if (n) b.replaceChildren(el("span", {}, n === "gone" ? `${active.name} was deleted or moved. Saving writes it again.` : `${active.name} was changed by another program, and there are unsaved changes here.`), ...(n === "changed" ? [el("button", { type: "button", onclick: () => void reload(active).catch(fail) }, "Load the file"), el("button", { type: "button", onclick: () => { active.notice = undefined; drawBanner(); } }, "Keep mine")] : []));
}

/* ---------- Session: open tabs and unsaved text come back at the next start ---------- */

let timer = 0, pending = false, ready = false;
const keptOf = (d: Doc): Kept => ({ path: d.path, name: d.name, lang: d.lang, encoding: d.encoding, eol: d.eol, stamp: d.stamp, text: dirty(d) || !d.path ? textOf(d) : undefined, head: d.state.selection.main.head, marks: ed.bookmarkLines(d.state) });
function keep(): void { if (!ready) return; pending = true; clearTimeout(timer); timer = window.setTimeout(() => void store(), 800); }
let storing: Promise<void> = Promise.resolve();
function store(): Promise<void> {
  clearTimeout(timer);
  // One after the other, so an older session never lands on a newer one.
  return (storing = storing.then(async () => {
    pending = false;
    const s: Session = { version: 2, tabs: docs.map(keptOf), active: docs.indexOf(active), folder: folder.path(), recent, settings, find: finder.kept() };
    try { await api("session/save", { text: JSON.stringify(s) }); } catch { pending = true; }
  }));
}
async function restore(k: Kept): Promise<Doc | null> {
  let d: Doc, file: FileText | null = null;
  if (k.path) try { file = await api<FileText>("read", { path: k.path, encoding: k.encoding }); } catch { try { file = await api<FileText>("read", { path: k.path }); } catch { /* unreadable now */ } }
  if (k.text === undefined && (!file || file.missing)) return null;
  if (file && !file.missing) {
    d = fromFile(file);
    if (k.text !== undefined) {
      d.state = d.state.update({ changes: ed.difference(file.text, k.text) }).state;
      d.encoding = k.encoding; d.eol = k.eol;
      if (k.stamp !== file.stamp && dirty(d)) { d.stamp = k.stamp; d.notice = "changed"; }
    }
  } else { d = untitled(k.text ?? "", k.lang); Object.assign(d, { path: k.path, name: k.name, encoding: k.encoding, eol: k.eol, stamp: null }); if (k.path) d.notice = "gone"; }
  if (d.lang !== k.lang) { d.lang = k.lang; d.state = d.state.update({ effects: ed.languageEffect(k.lang) }).state; if (k.lang !== "text") d.state = d.state.update({ effects: setOutline.of(read(d.state, k.lang)) }).state; }
  const head = Math.min(k.head, d.state.doc.length);
  d.state = d.state.update({ selection: { anchor: head }, effects: ed.setBookmarks(d.state, k.marks ?? []) }).state;
  d.scroll = EditorView.scrollIntoView(head, { y: "center" });
  return d;
}

/** Notice files which other programs change, delete or bring back. */
async function watch(): Promise<void> {
  const list = docs.filter((d) => d.path && d.stamp !== undefined);
  if (busy || !list.length) return;
  const { stamps } = await api<{ stamps: (string | null)[] }>("stat", { paths: list.map((d) => d.path) });
  for (const [i, d] of list.entries()) {
    const now = stamps[i];
    if (now && now === d.stamp && d.notice === "gone") { d.notice = undefined; seen.delete(d); drawTabs(); drawBanner(); }
    if (busy || !docs.includes(d) || now === d.stamp || seen.get(d) === now) continue;
    seen.set(d, now);
    if (now === null) d.notice = "gone";
    else if (dirty(d) && d.notice !== "gone") d.notice = "changed";
    else try { d.notice = undefined; await reload(d); toast(`${d.name} changed on disk and was loaded again`); } catch (e) { fail(e); }
    drawTabs(); drawBanner();
  }
}
/** What was already reported about a file, so it is said once. */
const seen = new WeakMap<Doc, string | null>();

async function inbox(): Promise<void> {
  const id = crypto.randomUUID();
  addEventListener("pagehide", () => navigator.sendBeacon("/api/bye", id));
  let boot = "", after = 0, lost = false;
  for (;;) try {
    const r = await api<{ boot: string; items: { seq: number; path: string; line?: number }[] }>("inbox", { boot, after, wait: true, title: document.title, window: id });
    if (r.boot !== boot) { boot = r.boot; after = 0; }
    if (lost) { lost = false; toast("Connected again"); keep(); }
    for (const i of r.items) { after = Math.max(after, i.seq); await open([i.path], { line: i.line }); }
  } catch (e) {
    if (!lost) { lost = true; fail(e); }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/* ---------- Keys ---------- */

const KEYS: Record<string, () => void> = {
  "ctrl+n": () => newTab(newLang()), "ctrl+t": () => newTab(newLang()), "ctrl+o": () => void openDialog(), "ctrl+s": () => void save(), "ctrl+alt+s": () => void save(active, true), "ctrl+shift+s": () => void saveAll(),
  "ctrl+w": () => void close([active]), "ctrl+f4": () => void close([active]), "ctrl+shift+t": () => void reopen(), "ctrl+r": () => void askReload(), "f5": () => void askReload(), "ctrl+tab": () => nextTab(1), "ctrl+shift+tab": () => nextTab(-1), "ctrl+pagedown": () => nextTab(1), "ctrl+pageup": () => nextTab(-1),
  "ctrl+shift+f": findFiles, "ctrl+f": () => ed.find(false)(view), "ctrl+shift+i": copyInstance, "ctrl+shift+a": () => run(ed.alignLines(active.lang))(), "alt+c": () => void columnEditor(), "ctrl+e": editHere, "ctrl+alt+w": () => insertDiagram("wavedrom"), "ctrl+alt+m": () => insertDiagram("mermaid"),
  "ctrl+=": () => zoom(1), "ctrl++": () => zoom(1), "ctrl+shift++": () => zoom(1), "ctrl+-": () => zoom(-1), "ctrl+0": () => zoom(0), "ctrl+p": () => toast("Printing is not supported"), "ctrl+j": () => {}, "ctrl+shift+n": () => {}, "ctrl+shift+w": () => {},
};
addEventListener("keydown", (e) => {
  // By position for letters, so the shortcuts work with a Thai keyboard too.
  const key = /^Key[A-Z]$/.test(e.code) ? e.code[3].toLowerCase() : /^Digit\d$/.test(e.code) && !e.shiftKey ? e.code[5] : e.key.toLowerCase();
  // AltGr types characters on some keyboards, and reports Ctrl+Alt.
  if (e.getModifierState("AltGraph")) return;
  const go = KEYS[`${e.ctrlKey || e.metaKey ? "ctrl+" : ""}${e.altKey ? "alt+" : ""}${e.shiftKey ? "shift+" : ""}${key}`];
  if (!go || e.defaultPrevented) return;
  // Never the browser's own meaning, such as closing the window; a dialog still gets the key.
  e.preventDefault();
  if (document.querySelector("dialog[open]")) return;
  e.stopPropagation();
  go();
}, true);
$("editor").addEventListener("wheel", (e) => { if (e.ctrlKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
$("editor").addEventListener("contextmenu", (e) => {
  if ((e.target as Element).closest(".cm-panels, input")) return;
  const s = view.state.selection.main, copy = () => view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to)).join("\n");
  popup(e, [
    { label: "Cut", key: "Ctrl+X", disabled: s.empty, run: () => void navigator.clipboard.writeText(copy()).then(() => view.dispatch(view.state.replaceSelection("")), fail) }, { label: "Copy", key: "Ctrl+C", disabled: s.empty, run: () => void navigator.clipboard.writeText(copy()).catch(fail) },
    { label: "Paste", key: "Ctrl+V", run: () => void navigator.clipboard.readText().then((t) => view.dispatch(view.state.replaceSelection(t.replace(/\r\n?/g, "\n")), { userEvent: "input.paste" }), () => toast("Use Ctrl+V: the browser did not allow reading the clipboard")) }, null,
    { label: "Toggle comment", key: "Ctrl+Q", run: run(ed.toggleComment) }, { label: "Align operators", key: "Ctrl+Shift+A", disabled: s.empty, run: run(ed.alignLines(active.lang)) }, { label: "Find in files …", key: "Ctrl+Shift+F", run: findFiles }, { label: "Copy as instance", key: "Ctrl+Shift+I", run: copyInstance }, null,
    { label: "Insert WaveDrom …", key: "Ctrl+Alt+W", run: () => insertDiagram("wavedrom") }, { label: "Insert Mermaid", key: "Ctrl+Alt+M", run: () => insertDiagram("mermaid") },
  ]);
});
// A browser does not tell where a dropped file is, so its text opens as a copy.
addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); e.stopPropagation(); } }, true);
addEventListener("drop", (e) => {
  const files = [...(e.dataTransfer?.files ?? [])];
  if (!files.length) return;
  e.preventDefault(); e.stopPropagation();
  void (async () => {
    for (const f of files) {
      const raw = await f.arrayBuffer();
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(raw); } catch { text = new TextDecoder("windows-874").decode(raw); }
      if (text.includes("\0")) { fail(`${f.name} is not a text file`); continue; }
      const d = untitled(text, langOf(f.name));
      d.name = f.name;
      activate(add(d));
    }
    toast("Opened as a copy. Use Open (Ctrl+O) to edit the file itself.");
  })();
}, true);
addEventListener("beforeunload", (e) => { if (pending) { void store(); e.preventDefault(); } });

/* ---------- Start ---------- */

async function start(): Promise<void> {
  let s: Partial<Session> = {};
  try { const { text } = await api<{ text: string }>("session"); if (text) s = JSON.parse(text); } catch (e) { fail(e); }
  settings = { ...DEFAULTS, ...s.settings };
  // Version 1 kept its default of two spaces; the Tab key now types a tab, unless it is chosen otherwise.
  if (s.version === 1) { settings.tab = DEFAULTS.tab; settings.spaces = DEFAULTS.spaces; }
  recent = s.recent ?? [];
  applyLook(); drawMenubar();
  const kept = s.tabs ?? [], all = await Promise.all(kept.map((k) => restore(k).catch(() => null)));
  docs = all.filter((d): d is Doc => !!d);
  for (const [i, d] of all.entries()) if (d && !d.path) d.name = kept[i].name;
  const current = all[s.active ?? 0] ?? docs[0];
  if (!docs.length) docs.push(untitled());
  activate(current ?? docs[0]);
  finder.restore(s.find ?? {});
  if (s.folder) await folder.open(s.folder).then(drawToolbar, () => {});
  ready = true;
  void inbox();
  addEventListener("focus", () => void watch().catch(() => {}));
  setInterval(() => { if (!document.hidden) void watch().catch(() => {}); }, 3000);
}
void start();
