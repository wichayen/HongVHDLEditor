import { acceptCompletion, autocompletion, Completion, CompletionContext, CompletionResult, snippetCompletion } from "@codemirror/autocomplete";
import { foldService, HighlightStyle, indentService, StreamLanguage, StringStream, syntaxHighlighting } from "@codemirror/language";
import { EditorState, Extension, StateEffect, StateField } from "@codemirror/state";
import { keymap, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { Block, findBlocks } from "./blocks";
import { Structure, structure } from "./scan";
import { Lang, WORDS, Words } from "./words";

/* ---------- Colours ---------- */

interface Mode { block: boolean; prev: string }
function parser(lang: Lang) {
  const vhdl = lang === "vhdl", { keywords, types, builtins } = WORDS[lang];
  const word = vhdl ? /^[\p{L}_][\p{L}\p{M}\p{N}_]*/u : /^\$?[\p{L}_][\p{L}\p{M}\p{N}_$]*/u;
  return StreamLanguage.define<Mode>({
    name: lang,
    startState: () => ({ block: false, prev: "" }),
    copyState: (s) => ({ ...s }),
    languageData: { commentTokens: vhdl ? { line: "--", block: { open: "/*", close: "*/" } } : { line: "//", block: { open: "/*", close: "*/" } }, closeBrackets: { brackets: ["(", "[", "{", '"'] }, wordChars: vhdl ? "" : "$`",
      // Also one letter further, to take the step back again for a name such as end_count.
      indentOnInput: vhdl ? /^\s*(end\w?|begin\w?|elsif|else\w?|\))$/i : /^\s*(end\w*|join\w*|[)\]}])$/ },
    token(s: StringStream, st: Mode) {
      if (st.block) { if (s.skipTo("*/")) { s.match("*/"); st.block = false; } else s.skipToEnd(); return "comment"; }
      if (s.eatSpace()) return null;
      if (s.match("/*")) { st.block = true; return "comment"; }
      if (s.match(vhdl ? "--" : "//")) { s.skipToEnd(); return "comment"; }
      const tick = st.prev;
      st.prev = "";
      if (s.match(vhdl ? /^"(?:[^"]|"")*"?/ : /^"(?:[^"\\]|\\.)*"?/)) return "string";
      if (vhdl) {
        if (tick !== "name" && s.match(/^'.'/)) return "string";
        if (s.match(/^\d[\d_]*#[\da-fA-F_.]+#(?:[eE][+-]?\d+)?|^\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?/)) return "number";
        if (s.match(/^\d*(?:[us]?[box]|d)"[^"]*"/i)) return "number";
        if (tick === "tick" && s.match(word)) { st.prev = "name"; return "attributeName"; }
        if (s.match(/^\\[^\\]+\\/)) { st.prev = "name"; return "variableName"; }
        if (s.match("'")) { st.prev = "tick"; return "operator"; }
        if (s.match(")")) { st.prev = "name"; return "bracket"; }
      } else {
        if (s.match(/^\d*\s*'[sS]?[bBoOdDhH]\s*[\da-fA-FxXzZ_?]+|^'[01xXzZ](?!\w)|^\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+|[munpf]?s\b)?/)) return "number";
        if (s.match(/^`\w+/)) return "meta";
        if (s.match(/^\\\S+/)) return "variableName";
      }
      const m = s.match(word) as RegExpMatchArray | null;
      if (m) {
        const w = vhdl ? m[0].toLowerCase() : m[0];
        st.prev = "name";
        if (keywords.has(w)) { st.prev = ""; return "keyword"; }
        if (types.has(w)) return "typeName";
        if (builtins.has(w) || w[0] === "$") return "builtin";
        return /^[\p{Lu}][\p{Lu}\d_]+$/u.test(m[0]) ? "constant" : "variableName";
      }
      if (s.match(/^[()[\]{}]/)) return "bracket";
      if (s.match(/^[<>=:+\-*/&|^~!?@#%]+/)) return "operator";
      s.next();
      return null;
    },
    tokenTable: { builtin: t.standard(t.name), constant: t.constant(t.name), attributeName: t.attributeName },
  });
}
const PARSERS: Partial<Record<Lang, StreamLanguage<Mode>>> = {};

const COLOURS = syntaxHighlighting(HighlightStyle.define([
  { tag: t.keyword, color: "var(--hl-keyword)", fontWeight: "var(--hl-weight)" },
  { tag: t.typeName, color: "var(--hl-type)" },
  { tag: t.comment, color: "var(--hl-comment)" },
  { tag: t.string, color: "var(--hl-string)" },
  { tag: t.number, color: "var(--hl-number)" },
  { tag: t.meta, color: "var(--hl-meta)" },
  { tag: t.standard(t.name), color: "var(--hl-builtin)" },
  { tag: t.constant(t.name), color: "var(--hl-constant)" },
  { tag: t.attributeName, color: "var(--hl-builtin)" },
  { tag: t.operator, color: "var(--hl-operator)" },
]));

/* ---------- Structure, kept up to date a moment after typing stops ---------- */

export interface Outline extends Structure { blocks: Block[]; stale: boolean }
export const setOutline = StateEffect.define<Outline>();
export const read = (state: EditorState, lang: Lang): Outline => {
  const text = state.doc.toString();
  return { ...structure(text, lang), blocks: findBlocks(text, lang), stale: false };
};
const EMPTY: Outline = { folds: [], items: [], units: [], blocks: [], stale: false };
export const outlineField = StateField.define<Outline>({
  create: () => EMPTY,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setOutline)) return e.value;
    if (!tr.docChanged) return v;
    const at = (n: number, side = 1) => tr.changes.mapPos(n, side);
    return {
      stale: true, items: v.items.map((i) => ({ ...i, from: at(i.from) })), units: v.units.map((u) => ({ ...u, from: at(u.from), to: at(u.to, -1) })),
      folds: v.folds.map((f) => ({ from: at(f.from), to: at(f.to, -1) })), blocks: v.blocks.map((b) => ({ ...b, from: at(b.from), to: at(b.to, -1), bodyFrom: at(b.bodyFrom), bodyTo: at(b.bodyTo, -1) })),
    };
  },
});
/** The outline of the text as it is now. */
export const freshOutline = (state: EditorState, lang: Lang): Outline => { const o = state.field(outlineField); return o.stale ? read(state, lang) : o; };

const follow = (lang: Lang) => ViewPlugin.fromClass(class {
  timer = 0;
  constructor(readonly view: import("@codemirror/view").EditorView) { if (view.state.field(outlineField).stale) this.later(); }
  update(u: ViewUpdate) { if (u.docChanged && u.state.field(outlineField).stale) this.later(); }
  later() { clearTimeout(this.timer); this.timer = window.setTimeout(() => this.view.dispatch({ effects: setOutline.of(read(this.view.state, lang)) }), Math.min(1000, 150 + this.view.state.doc.length / 5000)); }
  destroy() { clearTimeout(this.timer); }
});

const folding = foldService.of((state, from, to) => {
  const { folds } = state.field(outlineField);
  // The first fold which starts on this line is the outermost one.
  let lo = 0, hi = folds.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (folds[mid].from < from) lo = mid + 1; else hi = mid; }
  for (; lo < folds.length && folds[lo].from <= to; lo++) {
    const end = Math.min(folds[lo].to, state.doc.length);
    if (end <= to) continue;
    const last = state.doc.lineAt(end), rest = state.sliceDoc(last.from, end).trim();
    // The line with the closing word stays in view, unless the fold covers it all (comments).
    const stop = rest && !/^\W*$/.test(rest) ? end : last.from - 1;
    if (stop > to) return { from: to, to: stop };
  }
  return null;
});

/* ---------- Indentation: as the line above, one step more after an opening word ---------- */

const OPENS = {
  vhdl: /\b(is|begin|then|else|loop|generate|record|port|generic|map|protected|select)\s*\(?\s*$|\bprocess\b\s*(\(.*\))?\s*$|\($|=>\s*$/i,
  verilog: /\b(begin|fork|generate|specify|table)\b(\s*:\s*\w+)?\s*$|[([{]\s*$|^\s*(module|interface|package|program|class|function|task|case[xz]?|(unique|priority)\s+case[xz]?|covergroup|property|sequence|clocking|checker)\b.*[;)]\s*$|\bcase[xz]?\s*\(.*\)(\s*inside)?\s*$/,
};
const CLOSES = {
  vhdl: /^\s*(end\b|begin\b|elsif\b|else\b|\))/i,
  verilog: /^\s*(end[a-z]*\b|join(_any|_none)?\b|[)\]}])/,
};
const indent = (lang: Lang) => indentService.of((cx, pos) => {
  const key = lang === "vhdl" ? "vhdl" : "verilog", line = cx.lineAt(pos, 1);
  const strip = (s: string) => s.replace(lang === "vhdl" ? /--.*$/ : /\/\/.*$/, "");
  let at = line.from, above = "";
  while (at > 0) { const l = cx.lineAt(at - 1, -1); at = l.from; if (l.text.trim()) { above = l.text; break; } }
  if (!above) return 0;
  let col = cx.countColumn(above, above.search(/\S/));
  const code = strip(above);
  if (OPENS[key].test(code)) col += cx.unit;
  const rest = cx.textAfterPos(pos, 1);
  if (CLOSES[key].test(rest) && !(lang === "vhdl" && /^\s*begin\b/i.test(rest) && !OPENS[key].test(code) && !/;\s*$/.test(code))) col -= cx.unit;
  return Math.max(0, col);
});

/* ---------- Completion ---------- */

const snip = (label: string, detail: string, text: string) => snippetCompletion(text, { label, detail, type: "text", boost: 1 });
const SNIPPETS: Record<"vhdl" | "verilog" | "systemverilog", Completion[]> = {
  vhdl: [
    snip("entity", "entity and architecture", "library ieee;\nuse ieee.std_logic_1164.all;\nuse ieee.numeric_std.all;\n\nentity ${name} is\n\tport (\n\t\tclk : in  std_logic;\n\t\t${port} : out std_logic\n\t);\nend entity ${name};\n\narchitecture rtl of ${name} is\nbegin\n\t${}\nend architecture rtl;"),
    snip("process", "clocked, synchronous reset", "${name} : process (${clk})\nbegin\n\tif rising_edge(${clk}) then\n\t\tif ${rst} = '1' then\n\t\t\t${}\n\t\telse\n\t\t\t\n\t\tend if;\n\tend if;\nend process ${name};"),
    snip("process_comb", "combinational", "${name} : process (all)\nbegin\n\t${}\nend process ${name};"),
    snip("case", "case ... is", "case ${state} is\n\twhen ${value} =>\n\t\t${}\n\twhen others =>\n\t\tnull;\nend case;"),
    snip("if", "if ... then", "if ${condition} then\n\t${}\nend if;"),
    snip("for_generate", "generate loop", "${g_name} : for ${i} in ${0} to ${N - 1} generate\n\t${}\nend generate ${g_name};"),
    snip("function", "function", "function ${name} (${a} : ${integer}) return ${integer} is\nbegin\n\treturn ${};\nend function ${name};"),
    snip("testbench_clock", "clock and reset", "${clk} <= not ${clk} after ${5 ns};\nrst <= '1', '0' after ${100 ns};"),
    snip("std_logic_vector", "(n downto 0)", "std_logic_vector(${WIDTH - 1} downto 0)"),
  ],
  verilog: [
    snip("module", "module", "module ${name} (\n\tinput wire clk,\n\toutput reg ${port}\n);\n\t${}\nendmodule"),
    snip("always", "clocked, synchronous reset", "always @(posedge ${clk}) begin\n\tif (${rst}) begin\n\t\t${}\n\tend else begin\n\t\t\n\tend\nend"),
    snip("case", "case", "case (${state})\n\t${value}: ${};\n\tdefault: ;\nendcase"),
    snip("for_generate", "generate loop", "genvar ${i};\ngenerate\n\tfor (${i} = 0; ${i} < ${N}; ${i} = ${i} + 1) begin : ${g_name}\n\t\t${}\n\tend\nendgenerate"),
  ],
  systemverilog: [
    snip("module", "module", "module ${name} #(\n\tparameter int ${WIDTH} = 8\n) (\n\tinput  logic clk,\n\toutput logic ${port}\n);\n\t${}\nendmodule"),
    snip("always_ff", "synchronous reset", "always_ff @(posedge ${clk}) begin\n\tif (${rst}) begin\n\t\t${}\n\tend else begin\n\t\t\n\tend\nend"),
    snip("always_comb", "combinational", "always_comb begin\n\t${}\nend"),
    snip("case", "unique case", "unique case (${state})\n\t${value}: ${};\n\tdefault: ;\nendcase"),
    snip("typedef_enum", "state type", "typedef enum logic [${1}:0] {${IDLE}, ${RUN}} ${state_t};"),
    snip("for_generate", "generate loop", "for (genvar ${i} = 0; ${i} < ${N}; ${i}++) begin : ${g_name}\n\t${}\nend"),
  ],
};
const wordItems = (w: Words): Completion[] => [
  ...[...w.keywords].map((label) => ({ label, type: "keyword" })), ...[...w.types].map((label) => ({ label, type: "type" })), ...[...w.builtins].map((label) => ({ label, type: "function" })),
];

const names = new WeakMap<object, Set<string>>();
function complete(lang: Lang) {
  const fixed = [...(lang === "text" ? [] : SNIPPETS[lang]), ...wordItems(WORDS[lang])], known = new Set(wordItems(WORDS[lang]).map((c) => c.label));
  return (cx: CompletionContext): CompletionResult | null => {
    const w = cx.matchBefore(/[\p{L}_$][\p{L}\p{N}_$]*/u);
    if (!w || (w.to - w.from < 2 && !cx.explicit)) return null;
    // Not in comments and strings.
    const line = cx.state.doc.lineAt(cx.pos), before = line.text.slice(0, w.from - line.from).replace(/"[^"]*"/g, "");
    if (before.includes(lang === "vhdl" ? "--" : "//") || before.includes('"')) return null;
    let all = names.get(cx.state.doc);
    if (!all) { names.set(cx.state.doc, all = new Set()); if (cx.state.doc.length < 2e6) for (const m of cx.state.doc.toString().matchAll(/[\p{L}_][\p{L}\p{N}_$]{2,}/gu)) all.add(m[0]); }
    const typed = w.text, own = [...all].filter((n) => n !== typed && !known.has(lang === "vhdl" ? n.toLowerCase() : n)).map((label) => ({ label, type: "variable", boost: 2 }));
    return { from: w.from, options: [...own, ...fixed], validFor: /^[\p{L}\p{N}_$]*$/u };
  };
}

export function language(lang: Lang): Extension {
  if (lang === "text") return [];
  return [
    (PARSERS[lang] ??= parser(lang)), COLOURS, outlineField.init((s) => read(s, lang)), follow(lang), folding, indent(lang),
    autocompletion({ override: [complete(lang)], icons: false }), keymap.of([{ key: "Tab", run: acceptCompletion }]),
  ];
}
