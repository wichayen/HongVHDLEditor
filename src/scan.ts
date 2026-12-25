import { Lang } from "./words";

/** Reads the structure of a source text: blocks which can fold, the outline, and the ports of design units. */

export interface Token { kind: "word" | "number" | "string" | "comment" | "punct" | "directive"; text: string; from: number; to: number }
export interface Fold { from: number; to: number }
export interface Item { kind: string; name: string; from: number; depth: number }
export interface Port { name: string; dir: string; type: string }
export interface Unit { name: string; lang: Lang; generics: Port[]; ports: Port[]; from: number; to: number }
export interface Structure { folds: Fold[]; items: Item[]; units: Unit[] }

const VHDL = /--[^\n]*|\/\*[^]*?(?:\*\/|$)|"(?:[^"\n]|"")*"?|\\[^\\\n]+\\|\d[\w.#]*(?:[eE][+-]?\d+)?|[\p{L}_][\p{L}\p{M}\p{N}_]*|'|<=|=>|:=|\S/gu;
const VERILOG = /\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)|"(?:[^"\\\n]|\\[^])*"?|\\\S+|\d*\s*'[sS]?[bBoOdDhH]\s*[\w?]+|'[01xXzZ](?!\w)|\d[\w.]*(?:[eE][+-]?\d+)?|`\w+|\$?[\p{L}_][\p{L}\p{M}\p{N}_$]*|::|<=|\S/gu;

export function tokenize(text: string, lang: Lang): Token[] {
  const out: Token[] = [], re = new RegExp(lang === "vhdl" ? VHDL : VERILOG);
  for (let m; (m = re.exec(text)); ) {
    let s = m[0];
    // 'x' is a character, but the tick of clk'event and std_logic'('0') is not the start of one.
    if (s === "'" && lang === "vhdl" && text[m.index + 2] === "'" && !(out.length && out[out.length - 1].to === m.index && (out[out.length - 1].kind === "word" || out[out.length - 1].text === ")"))) {
      s = text.slice(m.index, m.index + 3);
      re.lastIndex = m.index + 3;
    }
    const c = s[0];
    const kind = s.startsWith("--") && lang === "vhdl" || s.startsWith("//") || s.startsWith("/*") ? "comment" : c === '"' || (c === "'" && s.length === 3 && lang === "vhdl") ? "string"
      : c === "`" ? "directive" : /^(\d|'.)/.test(s) ? "number" : /^[\p{L}_$\\]/u.test(s) && s.length > (c === "\\" ? 1 : 0) ? "word" : "punct";
    out.push({ kind, text: s, from: m.index, to: m.index + s.length });
  }
  return out;
}

export function structure(text: string, lang: Lang): Structure {
  if (lang === "text") return { folds: [], items: [], units: [] };
  const all = tokenize(text, lang), folds = commentFolds(text, all), t = all.filter((x) => x.kind !== "comment");
  const s = lang === "vhdl" ? vhdl(t, folds) : verilog(text, t, folds, lang);
  // Several folds may start on one line; the outermost comes first.
  s.folds.sort((a, b) => a.from - b.from || b.to - a.to);
  s.items.sort((a, b) => a.from - b.from);
  return s;
}

/** Runs of comment lines, and block comments. */
function commentFolds(text: string, all: Token[]): Fold[] {
  const out: Fold[] = [];
  const alone = (k: Token) => /(^|\n)[ \t]*$/.test(text.slice(Math.max(0, k.from - 200), k.from));
  for (let i = 0; i < all.length; i++) {
    if (all[i].kind !== "comment") continue;
    if (all[i].text.startsWith("/*")) { out.push({ from: all[i].from, to: all[i].to }); continue; }
    if (!alone(all[i])) continue;
    let j = i;
    while (all[j + 1]?.kind === "comment" && !all[j + 1].text.startsWith("/*") && /^[ \t\r]*\n[ \t]*$/.test(text.slice(all[j].to, all[j + 1].from))) j++;
    if (j > i) out.push({ from: all[i].from, to: all[j].to });
    i = j;
  }
  return out;
}

interface Open { word: string; from: number; item: boolean }
class Blocks {
  stack: Open[] = [];
  constructor(readonly folds: Fold[], readonly items: Item[]) {}
  open(word: string, from: number, kind = "", name = ""): void {
    if (kind) this.items.push({ kind, name, from, depth: this.stack.filter((o) => o.item).length });
    this.stack.push({ word, from, item: !!kind });
  }
  /** Close the innermost block of one of these words. Code which is being typed may not balance, so a stray end is ignored. */
  close(to: number, ...words: string[]): Open | undefined {
    const i = words.length ? this.stack.findLastIndex((o) => words.includes(o.word)) : this.stack.length - 1;
    if (i < 0) return undefined;
    const [o] = this.stack.splice(i);
    this.folds.push({ from: o.from, to });
    return o;
  }
  leaf(kind: string, name: string, from: number): void { this.items.push({ kind, name, from, depth: this.stack.filter((o) => o.item).length }); }
}

/** Index of the token which closes the bracket at i. */
function match(t: Token[], i: number): number {
  let depth = 0;
  for (let k = i; k < t.length; k++) { if (/^[([{]$/.test(t[k].text)) depth++; else if (/^[)\]}]$/.test(t[k].text) && --depth === 0) return k; }
  return t.length - 1;
}
const parens = (t: Token[], b: Blocks) => {
  const open: number[] = [];
  for (const k of t) { if (k.text === "(") open.push(k.from); else if (k.text === ")" && open.length) b.folds.push({ from: open.pop()!, to: k.from }); }
};
const plain = (text: Token[]) => text.map((k, i) => (i && text[i - 1].to < k.from ? " " : "") + k.text).join("");

/* ---------- VHDL ---------- */

function vhdl(t: Token[], folds: Fold[]): Structure {
  const b = new Blocks(folds, []), units: Unit[] = [], w = (i: number) => (t[i]?.kind === "word" ? t[i].text.toLowerCase() : t[i]?.text ?? "");
  const name = (i: number) => t[i]?.text ?? "";
  parens(t, b);
  let start = 0;
  const open: Unit[] = [];
  for (let i = 0; i < t.length; i++) {
    const k = w(i), from = t[i].from, prev = w(i - 1), label = prev === ":" ? name(i - 2) : "", at = label ? t[i - 2].from : from;
    if (k === ";") { start = i + 1; continue; }
    if (t[i].kind !== "word") continue;
    if (k === "end") {
      const next = w(i + 1), after = w(i + 2);
      const word = next === "package" && after === "body" ? "package" : next === "protected" ? "protected" : next;
      const known = ["entity", "architecture", "process", "if", "case", "loop", "generate", "component", "record", "block", "package", "function", "procedure", "protected", "units", "configuration", "context", "for"].includes(word);
      const o = known ? b.close(from, ...(word === "generate" ? ["generate", "if", "case"] : [word])) : b.close(from);
      if (o?.word === "entity" || o?.word === "component") { const u = open.pop(); if (u) u.to = t[i].to; }
      while (i < t.length && w(i) !== ";") i++;
      start = i + 1;
      continue;
    }
    if ((k === "entity" || k === "component") && w(i + 2) === "is" || (k === "component" && prev !== ":" && /^(is|port|generic)$/.test(w(i + 2)))) {
      b.open(k, from, k, name(i + 1));
      const u: Unit = { name: name(i + 1), lang: "vhdl", generics: [], ports: [], from, to: from };
      for (let j = i + 2; j < t.length && !/^(end|architecture|begin)$/.test(w(j)); j++) if (/^(port|generic)$/.test(w(j)) && w(j + 1) === "(") {
        const e = match(t, j + 1);
        (w(j) === "port" ? u.ports : u.generics).push(...vhdlPorts(t.slice(j + 2, e)));
        j = e;
      }
      units.push(u); open.push(u);
    } else if (k === "architecture") b.open(k, from, k, `${name(i + 1)} of ${name(i + 3)}`);
    else if (k === "configuration" && w(i + 4) === "is") b.open(k, from, k, name(i + 1));
    else if (k === "context" && w(i + 2) === "is") b.open(k, from, k, name(i + 1));
    else if (k === "package") {
      const body = w(i + 1) === "body", n = i + (body ? 2 : 1);
      if (w(n + 1) === "is" && w(n + 2) !== "new") b.open(k, from, body ? "package body" : k, name(n));
    } else if (k === "process") b.open(k, at, k, label || "process");
    else if (k === "function" || k === "procedure") {
      let j = i + 2;
      while (j < t.length && !/^(is|;)$/.test(w(j))) j = w(j) === "(" ? match(t, j) + 1 : j + 1;
      if (w(j) === "is" && w(j + 1) !== "new") b.open(k, from, k, name(i + 1));
    } else if (k === "block" && prev !== "end") b.open(k, at, k, label || "block");
    else if (k === "if" || k === "case") b.open(k, at);
    else if (k === "loop") b.open(k, t[start]?.from ?? from);
    else if (k === "generate") {
      const first = w(start + 1) === ":" ? start + 2 : start;
      const label = first > start ? name(start) : "generate", top = b.stack[b.stack.length - 1];
      if (w(first) === "for") b.open(k, t[start].from, k, label);
      // "if ... generate" was taken for a plain if until here.
      else if (top && w(first) === top.word && top.from >= t[start].from) { b.stack.pop(); b.open(k, top.from, k, label); }
    } else if (k === "for" && start === i && b.stack.some((o) => o.word === "configuration")) b.open(k, from);
    else if (k === "record" || k === "units" || k === "protected") b.open(k, t[start]?.from ?? from);
    // A label and a name followed by a map is an instance.
    else if (label && i - 2 === start && b.stack.length) {
      let j = /^(entity|component|configuration)$/.test(k) ? i + 1 : i;
      const n = j;
      while (w(j + 1) === ".") j += 2;
      const of = plain(t.slice(n, j + 1));
      if (w(j + 1) === "(") j = match(t, j + 1);
      if (/^(port|generic)$/.test(w(j + 1)) && w(j + 2) === "map" || (n > i && w(j + 1) === ";")) b.leaf("instance", `${label} : ${of}`, at);
    }
    if (/^(is|begin|then|else|generate|loop|record|declare)$/.test(k) || (k === ">" && prev === "=")) start = i + 1;
  }
  while (b.stack.length) b.stack.pop();
  return { folds, items: b.items, units: units.map((u) => ({ ...u, to: u.to === u.from ? t[t.length - 1].to : u.to })) };
}

function vhdlPorts(t: Token[]): Port[] {
  const out: Port[] = [];
  for (const item of splitAt(t, ";")) {
    const c = item.findIndex((k) => k.text === ":");
    if (c < 1) continue;
    let rest = item.slice(c + 1), dir = "";
    if (/^(in|out|inout|buffer|linkage)$/i.test(rest[0]?.text ?? "")) { dir = rest[0].text.toLowerCase(); rest = rest.slice(1); }
    const init = rest.findIndex((k) => k.text === ":=");
    for (const n of splitAt(item.slice(0, c).filter((k) => !/^(signal|constant)$/i.test(k.text)), ",")) out.push({ name: plain(n), dir, type: plain(init < 0 ? rest : rest.slice(0, init)) });
  }
  return out;
}
function splitAt(t: Token[], at: string): Token[][] {
  const out: Token[][] = [[]];
  let depth = 0;
  for (const k of t) {
    if (/^[([{]$/.test(k.text)) depth++; else if (/^[)\]}]$/.test(k.text)) depth--;
    if (k.text === at && !depth) out.push([]); else out[out.length - 1].push(k);
  }
  return out.filter((x) => x.length);
}

/* ---------- Verilog and SystemVerilog ---------- */

const PAIRS: Record<string, string[]> = {
  end: ["begin"], endmodule: ["module", "macromodule"], endfunction: ["function"], endtask: ["task"], endcase: ["case", "casex", "casez", "randcase"], endinterface: ["interface"],
  endpackage: ["package"], endclass: ["class"], endgenerate: ["generate"], endprogram: ["program"], endgroup: ["covergroup"], endproperty: ["property"], endsequence: ["sequence"],
  endclocking: ["clocking"], endchecker: ["checker"], endspecify: ["specify"], endtable: ["table"], endprimitive: ["primitive"], endconfig: ["config"], join: ["fork"], join_any: ["fork"], join_none: ["fork"],
};
const NAMED = new Set(["module", "macromodule", "interface", "package", "class", "program", "function", "task", "covergroup", "property", "sequence", "clocking", "checker", "primitive"]);
const PLAIN = new Set(["begin", "case", "casex", "casez", "randcase", "generate", "fork", "specify", "table", "config"]);
const NOT_A_TYPE = /^(module|begin|end|else|if|for|while|repeat|case|assign|return|typedef|else|initial|final|always\w*|posedge|negedge|import|export|input|output|inout|parameter|localparam|genvar|function|task|new|assert|assume|cover|property|wait|unique|priority|default|disable|and|or|nand|nor|xor|xnor|not|buf)$/;

function verilog(text: string, t: Token[], folds: Fold[], lang: Lang): Structure {
  const b = new Blocks(folds, []), units: Unit[] = [], w = (i: number) => t[i]?.text ?? "";
  parens(t, b);
  const ifdefs: number[] = [];
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    const k = w(i), from = t[i].from;
    if (k === "`ifdef" || k === "`ifndef") ifdefs.push(from);
    else if (k === "`endif" && ifdefs.length) folds.push({ from: ifdefs.pop()!, to: from });
    if (t[i].kind === "directive") {
      // Conditions take a name, the others the rest of their line. A macro may stand for anything.
      if (/^`(ifdef|ifndef|elsif)$/.test(k)) i++;
      else if (/^`(define|undef|include|timescale|default_nettype|line|pragma|begin_keywords)$/.test(k)) {
        let end = from;
        do end = text.indexOf("\n", end + 1); while (end > 0 && /\\\r?$/.test(text.slice(end - 2, end)));
        while (i + 1 < t.length && (end < 0 || t[i + 1].from < end)) i++;
      } else if (!/^`(else|endif|resetall|celldefine|endcelldefine|end_keywords)$/.test(k)) continue;
      start = i + 1;
      continue;
    }
    if (k === ";") { start = i + 1; continue; }
    if (t[i].kind !== "word") continue;
    if (Object.hasOwn(PAIRS, k)) {
      const o = b.close(from, ...PAIRS[k]);
      if (o && NAMED.has(o.word)) { const u = units.findLast((x) => x.from === o.from); if (u) u.to = t[i].to; }
      if (w(i + 1) === ":") i += 2;
      start = i + 1;
      continue;
    }
    if (PLAIN.has(k)) {
      // "wait fork" and "disable fork" open nothing.
      if (!(k === "fork" && /^(wait|disable)$/.test(w(i - 1)))) b.open(k, from);
      if (k === "begin" || k === "fork") { if (w(i + 1) === ":") i += 2; start = i + 1; }
      if (k === "generate") start = i + 1;
      continue;
    }
    if (NAMED.has(k)) {
      const before = t.slice(start, i).map((x) => x.text);
      // Declarations without a body.
      if (before.some((x) => /^(extern|pure|import|export|typedef|assert|assume|cover|restrict|virtual|expect|with)$/.test(x) && !(x === "virtual" && /^(class|function|task)$/.test(k)))) continue;
      if (k === "interface" && w(i + 1) === "class") continue;
      let j = i + 1;
      if (k === "function" || k === "task") { while (j < t.length && !/^[(;]$/.test(w(j))) j = w(j) === "[" ? match(t, j) + 1 : j + 1; j--; }
      else while (/^(automatic|static)$/.test(w(j))) j++;
      if (t[j]?.kind !== "word" || (k === "clocking" && w(j + 1) === ";" && before.includes("default"))) continue;
      let name = w(j);
      if (w(j - 1) === "::") name = `${w(j - 2)}::${name}`;
      b.open(k, from, k, name);
      if (/^(module|macromodule|interface|program)$/.test(k)) {
        const u: Unit = { name, lang, generics: [], ports: [], from, to: t[t.length - 1].to };
        let q = j + 1;
        while (w(q) === "import") { while (q < t.length && w(q) !== ";") q++; q++; }
        if (w(q) === "#" && w(q + 1) === "(") { const e = match(t, q + 1); u.generics = params(t.slice(q + 2, e)); q = e + 1; }
        if (w(q) === "(") { const e = match(t, q); u.ports = ports(t.slice(q + 1, e)); q = e + 1; }
        if (!u.ports.some((p) => p.dir)) u.ports = oldPorts(t.slice(q), u.ports);
        units.push(u);
      }
      while (j < t.length && w(j) !== ";") j++;
      i = j; start = j + 1;
      continue;
    }
    if (/^always(_ff|_comb|_latch)?$|^(initial|final)$/.test(k) && i === start) {
      const e = w(i + 1) === "@" ? (w(i + 2) === "(" ? match(t, i + 2) : i + 2) : i;
      b.leaf(k, plain(t.slice(i, e + 1)).replace(/\s+/g, " "), from);
      i = e; start = e + 1;
      continue;
    }
    // "type name (" or "type #(...) name (" at the start of a statement inside a module is an instance.
    if (i === start && !NOT_A_TYPE.test(k) && b.stack.some((o) => /^(module|macromodule|interface|program)$/.test(o.word)) && !b.stack.some((o) => /^(function|task|class|case[xz]?|property|sequence|covergroup)$/.test(o.word))) {
      let j = i + 1;
      if (w(j) === "#" && w(j + 1) === "(") j = match(t, j + 1) + 1;
      const n = j;
      if (t[j]?.kind === "word" && t[j].from > t[j - 1].to - 1) {
        j++;
        while (w(j) === "[") j = match(t, j) + 1;
        if (w(j) === "(") { b.leaf("instance", `${w(n)} : ${k}`, from); i = match(t, j); }
      }
    }
    if (k === "else") start = i + 1;
  }
  return { folds, items: b.items, units };
}

function params(t: Token[]): Port[] {
  return splitAt(t, ",").map((p) => {
    const eq = p.findIndex((k) => k.text === "="), left = p.slice(0, eq < 0 ? undefined : eq).filter((k) => !/^(parameter|localparam)$/.test(k.text));
    let n = left.length - 1;
    while (n > 0 && left[n].text === "]") { while (n > 0 && left[n].text !== "[") n--; n--; }
    return { name: left[n]?.text ?? "", dir: "", type: eq < 0 ? "" : plain(p.slice(eq + 1)) };
  }).filter((p) => p.name);
}
function ports(t: Token[]): Port[] {
  let dir = "", type = "";
  return splitAt(t, ",").map((p) => {
    const eq = p.findIndex((k) => k.text === "=");
    let left = eq < 0 ? p : p.slice(0, eq), n = left.length - 1;
    while (n > 0 && left[n].text === "]") { while (n > 0 && left[n].text !== "[") n--; n--; }
    const name = left[n]?.kind === "word" ? left[n].text : "";
    left = left.slice(0, n);
    if (/^(input|output|inout|ref)$/.test(left[0]?.text ?? "")) { dir = left[0].text; type = plain(left.slice(1)); }
    // An interface port has a type but no direction.
    else if (left.length) { type = plain(left); if (left[0].text !== "[" && !/^(wire|reg|logic|var)$/.test(left[0].text)) dir = "interface"; }
    return { name, dir, type };
  }).filter((p) => p.name);
}
/** Verilog-1995 headers list only names; the directions follow in the body. */
function oldPorts(t: Token[], names: Port[]): Port[] {
  const found = new Map<string, Port>();
  for (let i = 0; i < t.length && t[i].text !== "endmodule"; i++) if (/^(input|output|inout)$/.test(t[i].text) && /^[;)]$/.test(t[i - 1]?.text ?? ";")) {
    let e = i;
    while (e < t.length && t[e].text !== ";") e++;
    for (const p of ports(t.slice(i, e))) found.set(p.name, p);
    i = e - 1;
  }
  return names.map((p) => found.get(p.name) ?? p);
}

/** Text which instantiates a unit, in its own language, with every port connected to a signal of the same name. */
export function instance(u: Unit): string {
  const list = (open: string, ps: Port[], pair: (p: Port, pad: string) => string, close: string, sep = ",") => {
    const w = Math.max(...ps.map((p) => p.name.length));
    return `${open}\n${ps.map((p, i) => `    ${pair(p, " ".repeat(w - p.name.length))}${i < ps.length - 1 ? sep : ""}`).join("\n")}\n  ${close}`;
  };
  if (u.lang === "vhdl") {
    const pair = (p: Port, pad: string) => `${p.name}${pad} => ${p.name}`;
    return `u_${u.name} : entity work.${u.name}${u.generics.length ? "\n  " + list("generic map (", u.generics, pair, ")") : ""}${u.ports.length ? "\n  " + list("port map (", u.ports, pair, ")") : ""};\n`;
  }
  const pair = (p: Port, pad: string) => `.${p.name}${pad} (${p.name})`;
  return `${u.name}${u.generics.length ? " " + list("#(", u.generics, pair, ")") : ""} u_${u.name} ${u.ports.length ? list("(", u.ports, pair, ")") : "()"};\n`;
}
