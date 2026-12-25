/** Small pieces of interface: elements, menus, questions, messages. */
type Child = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") e.className = String(v);
    else if (k in e && typeof v !== "string") (e as unknown as Record<string, unknown>)[k] = v;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  e.append(...children.filter((c): c is Node | string => !!c || c === ""));
  return e;
}

export interface Item { label: string; run?: () => void; key?: string; checked?: boolean; disabled?: boolean; items?: (Item | null)[] }

let closeMenu: (() => void) | null = null;
export const menuOpen = () => !!closeMenu;
/** A menu at a point. It is a popover, so it also shows above a dialog. */
export function menu(items: (Item | null)[], x: number, y: number, opts: { closed?: () => void; step?: (dir: 1 | -1) => void } = {}): void {
  closeMenu?.();
  const back = document.activeElement as HTMLElement | null, open: HTMLElement[] = [];
  const close = (refocus = true) => {
    if (closeMenu !== close) return;
    closeMenu = null;
    for (const p of open) p.remove();
    removeEventListener("pointerdown", outside, true); removeEventListener("blur", away);
    opts.closed?.();
    if (refocus) back?.focus({ preventScroll: true });
  };
  const outside = (e: Event) => { if (!open.some((p) => p.contains(e.target as Node))) close(false); };
  const away = () => close();
  const show = (list: (Item | null)[], px: number, py: number, level: number, beside = 0) => {
    for (const p of open.splice(level)) p.remove();
    const pop = el("div", { class: "menu", role: "menu", popover: "manual", tabindex: "-1" });
    for (const i of list) {
      if (!i) { pop.append(el("div", { class: "menu-sep" })); continue; }
      const b = el("button", { class: "menu-item", role: "menuitem", disabled: !!i.disabled, type: "button" }, el("span", { class: "menu-check" }, i.checked ? "✓" : ""), el("span", { class: "menu-label" }, i.label), el("span", { class: "menu-key" }, i.items ? "▸" : i.key ?? ""));
      const sub = () => { const r = b.getBoundingClientRect(); show(i.items!, r.right - 2, r.top - 5, level + 1, r.left + 2); };
      b.addEventListener("click", () => { if (i.items) sub(); else { close(); i.run?.(); } });
      b.addEventListener("pointerenter", () => { b.focus({ preventScroll: true }); if (i.items) sub(); else for (const p of open.splice(level + 1)) p.remove(); });
      b.addEventListener("keydown", (e) => { if (e.key === "ArrowRight" && i.items) { e.stopPropagation(); e.preventDefault(); sub(); (open[level + 1]?.querySelector("button:not(:disabled)") as HTMLElement)?.focus(); } });
      pop.append(b);
    }
    pop.addEventListener("keydown", (e) => {
      const all = [...pop.querySelectorAll<HTMLElement>("button:not(:disabled)")], at = all.indexOf(document.activeElement as HTMLElement);
      if (e.key === "ArrowDown") all[(at + 1) % all.length]?.focus();
      else if (e.key === "ArrowUp") all[(at - 1 + all.length) % all.length]?.focus();
      else if (e.key === "ArrowLeft" && level) { for (const p of open.splice(level)) p.remove(); (open[level - 1].querySelector("button:focus, button") as HTMLElement)?.focus(); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") opts.step?.(e.key === "ArrowRight" ? 1 : -1);
      else if (e.key === "Escape" || e.key === "Tab") close();
      else return;
      e.preventDefault(); e.stopPropagation();
    });
    pop.addEventListener("contextmenu", (e) => e.preventDefault());
    (document.querySelector("dialog[open]") ?? document.body).append(pop);
    open.push(pop);
    pop.showPopover();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = `${px + w > innerWidth ? Math.max(0, beside ? beside - w : innerWidth - w) : px}px`;
    pop.style.top = `${Math.max(0, Math.min(py, innerHeight - h))}px`;
    if (!level) pop.focus({ preventScroll: true });
  };
  closeMenu = close;
  show(items, x, y, 0);
  addEventListener("pointerdown", outside, true); addEventListener("blur", away);
}

/** A question with buttons. Null means it was dismissed. */
export function ask<T extends string>(title: string, body: Child | Child[], buttons: [T, string][], ready?: (d: HTMLDialogElement) => void): Promise<T | null> {
  return new Promise((done) => {
    const d = el("dialog", { class: "ask" });
    const form = el("form", { method: "dialog" }, el("h2", {}, title), el("div", { class: "ask-body" }, ...(Array.isArray(body) ? body : [body])),
      el("div", { class: "ask-buttons" }, ...buttons.map(([value, label], i) => el("button", { value, class: i ? "" : "primary", type: "submit" }, label)), el("button", { value: "", type: "button", onclick: () => d.close("") }, "Cancel")));
    d.append(form);
    d.addEventListener("close", () => { d.remove(); done((d.returnValue || null) as T | null); });
    d.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(d);
    d.showModal();
    ready?.(d);
  });
}

let box: HTMLElement | null = null;
export function toast(text: string, kind: "info" | "error" = "info"): void {
  box?.remove();
  const b = box = el("div", { class: `toast ${kind}`, popover: "manual", role: kind === "error" ? "alert" : "status", onclick: () => b.remove() }, text);
  (document.querySelector("dialog[open]") ?? document.body).append(b);
  b.showPopover();
  setTimeout(() => b.remove(), kind === "error" ? 9000 : 3500);
}
export const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e), "error");
