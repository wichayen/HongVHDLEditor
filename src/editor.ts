import { closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import {
  addCursorAbove, addCursorBelow, copyLineDown, cursorMatchingBracket, defaultKeymap, deleteLine, history, historyKeymap, indentLess, indentMore, moveLineDown, moveLineUp, toggleBlockComment, toggleComment,
} from "@codemirror/commands";
import { bracketMatching, codeFolding, foldAll, foldGutter, foldKeymap, indentOnInput, indentUnit, unfoldAll } from "@codemirror/language";
import { gotoLine, highlightSelectionMatches, openSearchPanel, search, searchKeymap, selectNextOccurrence } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, Extension, Prec, RangeSet, StateEffect, StateField, Text } from "@codemirror/state";
import { Command, crosshairCursor, drawSelection, dropCursor, EditorView, gutter, GutterMarker, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, highlightTrailingWhitespace, highlightWhitespace, keymap, lineNumbers, rectangularSelection } from "@codemirror/view";
import { diagrams, EditBlock } from "./diagrams";
import { language } from "./language";
import { align, series } from "./textops";
import { Lang } from "./words";

/** The editor of one tab: its extensions and the commands of the Edit menu. */

export interface Settings { dark: boolean; wrap: boolean; whitespace: boolean; diagrams: boolean; tab: number; spaces: boolean; size: number; outline: boolean }
export const DEFAULTS: Settings = { dark: matchMedia("(prefers-color-scheme: dark)").matches, wrap: false, whitespace: false, diagrams: true, tab: 4, spaces: false, size: 14, outline: true };

/* ---------- Bookmarks ---------- */

const flip = StateEffect.define<number>({ map: (p, c) => c.mapPos(p) });
class Mark extends GutterMarker { toDOM() { const s = document.createElement("span"); s.className = "bookmark"; return s; } }
const MARK = new Mark();
export const bookmarks = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) if (e.is(flip)) {
      let had = false;
      set.between(e.value, e.value, () => { had = true; });
      set = set.update(had ? { filter: (from) => from !== e.value } : { add: [MARK.range(e.value)] });
    }
    return set;
  },
});
export const bookmarkLines = (s: EditorState): number[] => { const out: number[] = []; s.field(bookmarks).between(0, s.doc.length, (p) => { out.push(s.doc.lineAt(p).number); }); return [...new Set(out)]; };
export const setBookmarks = (s: EditorState, lines: number[]) => lines.filter((n) => n <= s.doc.lines).map((n) => flip.of(s.doc.line(n).from));
export const toggleBookmark: Command = (v) => { v.dispatch({ effects: flip.of(v.state.doc.lineAt(v.state.selection.main.head).from) }); return true; };
const stepBookmark = (dir: 1 | -1): Command => (v) => {
  const at = v.state.doc.lineAt(v.state.selection.main.head).number, all = bookmarkLines(v.state);
  const next = dir > 0 ? all.find((n) => n > at) ?? all[0] : all.filter((n) => n < at).pop() ?? all[all.length - 1];
  if (next) goTo(v, v.state.doc.line(next).from);
  return true;
};
export const nextBookmark = stepBookmark(1), previousBookmark = stepBookmark(-1);

/* ---------- Commands ---------- */

export function goTo(v: EditorView, from: number, to = from): void {
  v.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(EditorSelection.range(from, to), { y: "center" }), userEvent: "select" });
  v.focus();
}
/** The lines the selection touches, with the end of a line-wise selection left out. */
function lines(s: EditorState): { from: number; to: number; text: string[] } {
  const r = s.selection.main, a = s.doc.lineAt(r.from), last = s.doc.lineAt(r.to), b = !r.empty && r.to === last.from && last.number > a.number ? s.doc.line(last.number - 1) : last;
  return { from: a.from, to: b.to, text: s.sliceDoc(a.from, b.to).split("\n") };
}
const rewrite = (whole: boolean, f: (text: string[], s: EditorState) => string[]): Command => (v) => {
  const s = v.state, l = whole && s.selection.main.empty ? { from: 0, to: s.doc.length, text: s.doc.toString().split("\n") } : lines(s), out = f(l.text, s);
  // Only the lines which change, so folds, bookmarks and the cursor stay.
  if (out.length === l.text.length) {
    let pos = l.from;
    const changes = l.text.flatMap((t, i) => { const from = pos; pos += t.length + 1; return t === out[i] ? [] : [{ from, to: from + t.length, insert: out[i] }]; });
    if (changes.length) v.dispatch({ changes, userEvent: "input" });
  } else v.dispatch({ changes: { from: l.from, to: l.to, insert: out.join("\n") }, userEvent: "input" });
  return true;
};
const letters = (f: (s: string) => string): Command => (v) => {
  v.dispatch(v.state.changeByRange((r) => {
    const w = r.empty ? v.state.wordAt(r.head) : r;
    if (!w) return { range: r };
    const insert = f(v.state.sliceDoc(w.from, w.to));
    return { changes: { from: w.from, to: w.to, insert }, range: insert.length === w.to - w.from ? r : EditorSelection.range(w.from, w.from + insert.length) };
  }), { userEvent: "input" });
  return true;
};
export const upper = letters((s) => s.toUpperCase()), lower = letters((s) => s.toLowerCase());
export const trimLines = rewrite(true, (t) => t.map((s) => s.trimEnd()));
export const untab = rewrite(true, (t, s) => t.map((l) => { let out = ""; for (const c of l) out += c === "\t" ? " ".repeat(s.tabSize - (out.length % s.tabSize)) : c; return out; }));
export const sortLines = rewrite(true, (t) => [...t].sort((a, b) => a.localeCompare(b)));
export const alignLines = (lang: Lang) => rewrite(false, (t) => align(t, lang === "vhdl" ? "--" : "//"));
export const duplicate: Command = (v) => {
  if (v.state.selection.main.empty) return copyLineDown(v);
  v.dispatch(v.state.changeByRange((r) => ({ changes: { from: r.to, insert: v.state.sliceDoc(r.from, r.to) }, range: EditorSelection.range(r.to, r.to + r.to - r.from) })), { userEvent: "input" });
  return true;
};
const insertTab: Command = (v) => {
  const s = v.state;
  if (s.readOnly) return false;
  if (s.selection.ranges.some((r) => s.doc.lineAt(r.from).number !== s.doc.lineAt(r.to).number)) return indentMore(v);
  const unit = s.facet(indentUnit);
  v.dispatch(s.changeByRange((r) => {
    const line = s.doc.lineAt(r.from), col = [...s.sliceDoc(line.from, r.from)].reduce((n, c) => n + (c === "\t" ? s.tabSize - (n % s.tabSize) : 1), 0);
    const insert = unit === "\t" ? "\t" : " ".repeat(unit.length - (col % unit.length));
    return { changes: { from: r.from, to: r.to, insert }, range: EditorSelection.cursor(r.from + insert.length) };
  }), { userEvent: "input", scrollIntoView: true });
  return true;
};
/** Column editor: the same text, or numbers which count up, at every cursor. */
export function fillColumn(v: EditorView, fill: { text: string } | { start: number; step: number; base: 2 | 8 | 10 | 16; zeros: boolean }): void {
  const n = v.state.selection.ranges.length, all = "text" in fill ? Array<string>(n).fill(fill.text) : series(n, fill.start, fill.step, fill.base, fill.zeros);
  let i = 0;
  v.dispatch(v.state.changeByRange((r) => { const insert = all[i++]; return { changes: { from: r.from, to: r.to, insert }, range: EditorSelection.cursor(r.from + insert.length) }; }), { userEvent: "input" });
}
export { cursorMatchingBracket, foldAll, gotoLine, openSearchPanel, toggleBlockComment, toggleComment, unfoldAll };

/** Open the search panel; with `replace` the cursor goes to that field once something is searched for. */
export const find = (replace: boolean): Command => (v) => {
  openSearchPanel(v);
  if (replace) (v.dom.querySelector<HTMLInputElement>(".cm-search input[name=search]")?.value ? v.dom.querySelector<HTMLInputElement>(".cm-search input[name=replace]") : null)?.select();
  return true;
};

/* ---------- Extensions ---------- */

const keys = Prec.high(keymap.of([
  { key: "Ctrl-d", run: duplicate }, { key: "Ctrl-l", run: deleteLine }, { key: "Ctrl-Shift-ArrowUp", run: moveLineUp }, { key: "Ctrl-Shift-ArrowDown", run: moveLineDown },
  { key: "Ctrl-q", run: toggleComment }, { key: "Ctrl-Shift-q", run: toggleBlockComment }, { key: "Ctrl-u", run: lower }, { key: "Ctrl-Shift-u", run: upper },
  { key: "Ctrl-g", run: gotoLine }, { key: "Ctrl-b", run: cursorMatchingBracket }, { key: "Ctrl-F2", run: toggleBookmark }, { key: "F2", run: nextBookmark }, { key: "Shift-F2", run: previousBookmark },
  { key: "Alt-0", run: foldAll }, { key: "Alt-Shift-0", run: unfoldAll }, { key: "Alt-Shift-ArrowUp", run: addCursorAbove }, { key: "Alt-Shift-ArrowDown", run: addCursorBelow },
  { key: "Ctrl-Alt-d", run: selectNextOccurrence }, { key: "Ctrl-h", run: find(true) },
]));
/** Keeps Grammarly out of the code: its button made the scroll bars flicker, and it sends the text to its servers. */
const noGrammarly = EditorView.contentAttributes.of({ "data-gramm": "false", "data-gramm_editor": "false", "data-enable-grammarly": "false" });
const base: Extension = [
  noGrammarly,
  keys, lineNumbers(), bookmarks, gutter({ class: "cm-bookmarks", markers: (v) => v.state.field(bookmarks), initialSpacer: () => MARK, domEventHandlers: { mousedown: (v, line) => { v.dispatch({ effects: flip.of(line.from) }); return true; } } }),
  highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter({ openText: "−", closedText: "+" }), codeFolding(), drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true),
  indentOnInput(), bracketMatching(), closeBrackets(), rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches({ minSelectionLength: 2, wholeWords: true }),
  search({ top: true }),
  keymap.of([...closeBracketsKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...defaultKeymap]),
  Prec.low(keymap.of([{ key: "Tab", run: insertTab, shift: indentLess }])),
];
const slots = { settings: new Compartment(), lang: new Compartment(), diagrams: new Compartment(), readOnly: new Compartment() };
const fromSettings = (s: Settings): Extension => [
  EditorState.tabSize.of(s.tab), indentUnit.of(s.spaces ? " ".repeat(s.tab) : "\t"), s.wrap ? EditorView.lineWrapping : [],
  s.whitespace ? [highlightWhitespace(), highlightTrailingWhitespace()] : [], EditorView.darkTheme.of(s.dark), EditorView.theme({ "&": { fontSize: `${s.size}px` } }),
];
const showDiagrams = (s: Settings, edit: EditBlock) => (s.diagrams ? diagrams(s.dark, edit) : []);

export function createState(doc: Text | string, lang: Lang, s: Settings, edit: EditBlock, more: Extension): EditorState {
  return EditorState.create({ doc, extensions: [slots.lang.of(language(lang)), slots.diagrams.of(showDiagrams(s, edit)), slots.settings.of(fromSettings(s)), slots.readOnly.of([]), base, more] });
}
export const settingsEffects = (s: Settings, edit: EditBlock) => [slots.settings.reconfigure(fromSettings(s)), slots.diagrams.reconfigure(showDiagrams(s, edit))];
export const languageEffect = (lang: Lang) => slots.lang.reconfigure(language(lang));

/** The smallest single change from one text to another, so the cursor, folds and undo survive a reload. */
export function difference(a: string, b: string): { from: number; to: number; insert: string } {
  let from = 0, end = 0;
  const most = Math.min(a.length, b.length);
  while (from < most && a[from] === b[from]) from++;
  while (end < most - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { from, to: a.length - end, insert: b.slice(from, b.length - end) };
}
