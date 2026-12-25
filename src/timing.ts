import { TimingEditor } from "obsidian-wavedrom-timing-editor/src/editor";
import { wavedromImage } from "obsidian-wavedrom-timing-editor/src/picture";
import { TEMPLATES } from "obsidian-wavedrom-timing-editor/src/templates";
import { ask, el, fail, menu } from "./ui";

/** The WaveDrom timing editor in a window of its own. `save` gets the new source; `file` also saves the file. */
export function openTiming(title: string, source: string, save: (value: string, file: boolean) => void, isNew = false): Promise<void> {
  return new Promise((done) => {
    const root = el("div", { class: "timing-root" }), d = el("dialog", { class: "timing" });
    let editor: TimingEditor, fresh = isNew;
    const store = (file: boolean): boolean => {
      try {
        editor.commit();
        const value = editor.value;
        if (fresh || editor.dirty || file) save(value, file);
        fresh = false;
        editor.markSaved(value);
        return true;
      } catch (e) { fail(e); return false; }
    };
    let asking = false;
    const close = async () => {
      if (asking) return;
      if (editor.dirty) {
        asking = true;
        const a = await ask("Keep the changes to this diagram?", "They are not in the source file yet.", [["yes", "Keep"], ["no", "Discard"]]);
        asking = false;
        if (!a || (a === "yes" && !store(false))) return;
      }
      d.close();
    };
    d.append(el("header", {}, el("strong", {}, title), el("button", { type: "button", class: "icon", title: "Close", "aria-label": "Close", onclick: close }, "✕")), root,
      el("div", { class: "wte-actions" }, el("span", { class: "muted" }, "Ctrl+S puts the diagram in the comment and saves the file"),
        el("button", { type: "button", onclick: close }, "Cancel"), el("button", { type: "button", class: "primary", onclick: () => { if (store(false)) d.close(); } }, isNew ? "Insert" : "Apply")));
    document.body.append(d);
    d.showModal();
    editor = new TimingEditor(root, source, {
      menu: (e, items) => { e.preventDefault(); menu(items, e.clientX, e.clientY); },
      preview: (s) => wavedromImage(document, s), templates: TEMPLATES,
    });
    editor.fit();
    root.focus();
    // Escape first cancels what is going on in the diagram.
    d.addEventListener("cancel", (e) => e.preventDefault());
    d.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); if (!editor.escape()) void close(); }
      else if (e.ctrlKey && e.key.toLowerCase() === "s") { e.preventDefault(); store(true); }
    });
    d.addEventListener("close", () => { if (d.open) return; editor.destroy(); d.remove(); done(); });
  });
}
