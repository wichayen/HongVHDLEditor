import { foldEffect, foldedRanges, unfoldEffect } from "@codemirror/language";
import { EditorSelection, EditorState, Extension, Prec, StateEffect, StateField } from "@codemirror/state";
import { Command, Decoration, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import { draw } from "obsidian-wavedrom-timing-editor/src/picture";
import { attachToolbar, copyPng } from "obsidian-wavedrom-timing-editor/src/view";
import { Block } from "./blocks";
import { outlineField } from "./language";
import { el, fail, toast } from "./ui";

/**
 * Shows the diagrams of comments: below their comment, or in place of it when it is a documentation
 * comment (--! //! /*!) and the cursor is somewhere else.
 */

interface Mermaid { initialize(config: object): void; render(id: string, text: string): Promise<{ svg: string }> }
let library: Promise<Mermaid> | null = null, themed = "", serial = 0, queue: Promise<unknown> = Promise.resolve();
/** Mermaid is large, so it is loaded when a file first needs it. */
const mermaid = () => (library ??= new Promise((ok, no) => {
  const s = el("script", { src: "/static/mermaid.js", onload: () => ok((window as unknown as { mermaid: Mermaid }).mermaid), onerror: () => { library = null; no(new Error("Mermaid could not be loaded")); } });
  document.head.append(s);
}));
const drawn = new Map<string, string>(), heights = new Map<string, number>();
const remember = <V>(m: Map<string, V>, k: string, v: V) => { m.delete(k); m.set(k, v); if (m.size > 200) m.delete(m.keys().next().value!); };

function renderMermaid(source: string, dark: boolean): Promise<string> {
  const key = `${dark} ${source}`, known = drawn.get(key);
  if (known) return Promise.resolve(known);
  // One at a time: Mermaid keeps its settings in one place.
  const job = queue.then(async () => {
    const m = await mermaid(), theme = dark ? "dark" : "default";
    if (themed !== theme) m.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: themed = theme, htmlLabels: false, flowchart: { htmlLabels: false } });
    const id = `mermaid-${++serial}`;
    try { const { svg } = await m.render(id, source); remember(drawn, key, svg); return svg; }
    finally { document.getElementById(id)?.remove(); document.getElementById(`d${id}`)?.remove(); }
  });
  queue = job.catch(() => undefined);
  return job;
}

export type EditBlock = (view: EditorView, block: Block) => void;

class Diagram extends WidgetType {
  constructor(readonly block: Block, readonly dark: boolean, readonly edit: EditBlock) { super(); }
  get key() { return `${this.block.kind} ${this.dark} ${this.block.body}`; }
  eq(o: Diagram) { return o.key === this.key; }
  get estimatedHeight() { return heights.get(this.key) ?? 140; }
  ignoreEvent() { return true; }
  toDOM(view: EditorView): HTMLElement {
    // The outer box has no margin: the editor would not count it, and line numbers would drift.
    const box = el("div", { class: "diagram wte-view" }), outer = el("div", { class: "diagram-row", contenteditable: "false" }, box), { kind, body } = this.block;
    // The widget outlives edits above it, so ask where it is now.
    const here = (): Block | undefined => { const at = view.posAtDOM(outer); return view.state.field(outlineField, false)?.blocks.find((b) => (b.to === at || b.from === at) && b.kind === kind); };
    const edit = () => { const b = here(); if (b) this.edit(view, b); };
    const source = () => { const b = here(); if (b) toggleSource(view, b); };
    let stop = () => {};
    const show = (picture: SVGElement | HTMLImageElement) => {
      box.prepend(picture);
      stop = attachToolbar(box, picture, [
        ...(kind === "wavedrom" ? [{ label: "Edit", title: "Edit in the timing editor (or double-click the diagram)", run: edit }] : []),
        { label: "Source", title: "Hide or show the source of this diagram", run: source },
        { label: "Copy", title: "Copy as picture", run: () => void copyPng(picture).then(() => toast("Picture copied"), fail) },
      ]);
    };
    const note = (text: string, error = false) => box.append(el("div", { class: error ? "diagram-error" : "diagram-note" }, text));
    box.addEventListener("dblclick", kind === "wavedrom" ? edit : () => { const b = here(); if (b && isHidden(view.state, b)) toggleSource(view, b); });
    if (kind === "wavedrom") {
      const { picture, notes } = body.trim() ? draw(document, body) : { picture: null, notes: [] };
      if (picture) show(picture);
      for (const n of notes) note(n, !picture);
      if (!picture) box.append(el("button", { type: "button", onclick: edit }, body.trim() ? "Open in the timing editor" : "Draw a diagram"));
    } else if (!body.trim()) note("Empty Mermaid diagram");
    else {
      note("Drawing …");
      renderMermaid(body, this.dark).then((svg) => {
        box.replaceChildren();
        const picture = new DOMParser().parseFromString(svg, "text/html").querySelector("svg")!;
        // Two views of one diagram may be in the page: the size goes on it, its own style stays inside by id.
        const [, , w, h] = (picture.getAttribute("viewBox") ?? "0 0 600 300").split(/[\s,]+/).map(Number);
        picture.setAttribute("width", String(w)); picture.setAttribute("height", String(h));
        picture.style.maxWidth = "none"; picture.style.height = "auto"; picture.style.display = "block";
        show(picture);
      }, (e) => { box.replaceChildren(); note(`Mermaid: ${String((e as Error)?.message ?? e).split("\n").slice(0, 4).join("\n")}`, true); }).finally(() => view.requestMeasure());
    }
    const size = new ResizeObserver(() => { if (outer.offsetHeight) remember(heights, this.key, outer.offsetHeight); view.requestMeasure(); });
    size.observe(outer);
    (outer as HTMLElement & { stop?: () => void }).stop = () => { stop(); size.disconnect(); };
    return outer;
  }
  destroy(dom: HTMLElement) { (dom as HTMLElement & { stop?: () => void }).stop?.(); }
}

/* ---------- Picture or source ---------- */

/** Show the source of every diagram, also where the cursor is not. */
const showAll = StateEffect.define<boolean>();
/** `moved`: the cursor was put where it is by the user. A file which has just been opened shows its pictures. */
const viewing = StateField.define<{ moved: boolean; all: boolean }>({
  create: () => ({ moved: false, all: false }),
  update(v, tr) {
    const moved = v.moved || (!!tr.selection && ["select", "input", "delete", "move", "undo", "redo"].some((e) => tr.isUserEvent(e)));
    let all = v.all;
    for (const e of tr.effects) if (e.is(showAll)) all = e.value;
    return moved === v.moved && all === v.all ? v : { moved, all };
  },
});
/** Only the picture of this diagram shows. */
function isHidden(s: EditorState, b: Block): boolean {
  const v = s.field(viewing, false);
  if (!v || !b.doc || v.all || b.to <= b.from) return false;
  if (v.moved && s.selection.ranges.some((r) => [r.head, r.anchor].some((p) => b.from <= p && p <= b.to))) return false;
  // An edit next to it may have joined it with other text, until the file is read again.
  return s.doc.lineAt(b.from).from === b.from && s.doc.lineAt(b.to).to === b.to;
}
/** Up and down go into the source, not past the picture. */
const enter = (dir: 1 | -1): Command => (view) => {
  const s = view.state, r = s.selection.main, line = s.doc.lineAt(r.head);
  if (s.selection.ranges.length > 1 || !r.empty) return false;
  const b = s.field(outlineField, false)?.blocks.find((x) => (dir > 0 ? x.from === line.to + 1 : x.to === line.from - 1) && isHidden(s, x));
  if (!b) return false;
  // A wrapped line has more rows to go through first.
  const next = view.moveVertically(r, dir > 0);
  if (next.head !== r.head && next.head >= line.from && next.head <= line.to && view.coordsAtPos(next.head)?.top !== view.coordsAtPos(r.head)?.top) return false;
  view.dispatch({ selection: EditorSelection.cursor(dir > 0 ? b.from : s.doc.lineAt(b.to).from), scrollIntoView: true, userEvent: "select" });
  return true;
};

export function sourceFold(view: EditorView, b: Block): { from: number; to: number } { return { from: view.state.doc.lineAt(b.from).to, to: b.to }; }
/** Fold the comment of a diagram away, so only the picture is left. In a documentation comment the cursor does that. */
export function toggleSource(view: EditorView, b: Block): void {
  if (b.doc && !view.state.field(viewing).all) {
    const s = view.state, after = b.to < s.doc.length ? b.to + 1 : b.from - 1;
    if (isHidden(s, b)) view.dispatch({ selection: { anchor: b.from }, scrollIntoView: true, userEvent: "select" });
    else if (after >= 0) view.dispatch({ selection: { anchor: after }, userEvent: "select" });
    view.focus();
  } else fold(view, b);
}
export function allSources(view: EditorView, blocks: Block[], hide: boolean): void {
  view.dispatch({ effects: showAll.of(!hide) });
  for (const b of blocks) fold(view, b, hide && !b.doc);
}
function fold(view: EditorView, b: Block, hide?: boolean): void {
  const effects: StateEffect<unknown>[] = [];
  foldedRanges(view.state).between(b.from, b.to, (from, to) => { effects.push(unfoldEffect.of({ from, to })); });
  if (effects.length ? hide === true : hide === false) return;
  view.dispatch({ effects: effects.length ? effects : foldEffect.of(sourceFold(view, b)) });
}

/** Diagrams are as wide as the window, not as the longest line. */
const width = ViewPlugin.fromClass(class {
  seen: ResizeObserver;
  constructor(view: EditorView) {
    this.seen = new ResizeObserver(() => { const gutter = view.dom.querySelector<HTMLElement>(".cm-gutters")?.offsetWidth ?? 0; view.dom.style.setProperty("--diagram-room", `${Math.max(120, view.scrollDOM.clientWidth - gutter - 16)}px`); });
    this.seen.observe(view.scrollDOM);
  }
  destroy() { this.seen.disconnect(); }
});

export function diagrams(dark: boolean, edit: EditBlock): Extension {
  return [width, viewing, Prec.high(keymap.of([{ key: "ArrowDown", run: enter(1) }, { key: "ArrowUp", run: enter(-1) }])), EditorView.decorations.compute([outlineField, viewing, "selection"], (state) => {
    const o = state.field(outlineField, false);
    return o ? Decoration.set(o.blocks.filter((b) => b.to > b.from).map((b) => {
      const widget = new Diagram(b, dark, edit);
      return isHidden(state, b) ? Decoration.replace({ widget, block: true }).range(b.from, b.to) : Decoration.widget({ widget, side: 1, block: true }).range(b.to);
    }), true) : Decoration.none;
  })];
}
