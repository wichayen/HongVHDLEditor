import { Lang } from "./words";

/**
 * Diagrams written in comments. Three ways are understood:
 *
 *   --! { signal: [         -- ```wavedrom          /* ```mermaid
 *   --!   ...               -- { signal: [...] }     * graph LR
 *   --! ] }                 -- ```                   * ``` *\/
 *
 * The first is the format of TerosHDL, and what the editor writes. In documentation comments
 * (--! //! /*!) the picture stands in place of the source until the cursor goes there.
 */
export interface Block {
  kind: "wavedrom" | "mermaid";
  body: string;
  /** Whole lines, including the fences. */
  from: number; to: number;
  /** Where the body is; empty when from === to. */
  bodyFrom: number; bodyTo: number;
  /** What starts every line of the body. */
  prefix: string;
  /** Inside a block comment. */
  inBlock: boolean;
  /** In a documentation comment: --! //! /*! */
  doc: boolean;
}
interface Line { from: number; to: number; prefix: string; text: string; inBlock: boolean; opens: boolean }

/** The comment part of every line, or null where a line is not all comment. */
function commentLines(text: string, lang: Lang): (Line | null)[] {
  const out: (Line | null)[] = [], mark = lang === "vhdl" ? /^\s*--+[!|]?/ : /^\s*\/\/+[!/]?/;
  let inside = false, pos = 0;
  for (const raw of text.split("\n")) {
    const from = pos, line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    pos += raw.length + 1;
    const at = (lead: string, inBlock: boolean, opens: boolean, end = line.length) => out.push({ from, to: from + line.length, prefix: lead, text: line.slice(lead.length, end), inBlock, opens });
    if (inside) {
      const close = line.indexOf("*/"), lead = /^\s*(\*(?!\/))?/.exec(line)![0];
      if (close >= 0) inside = false;
      at(lead, true, false, close < 0 ? undefined : Math.max(lead.length, close));
      continue;
    }
    const m = mark.exec(line);
    if (m) { at(m[0], false, false); continue; }
    const open = /^\s*\/\*+!?/.exec(line);
    if (open) {
      const close = line.indexOf("*/", open[0].length);
      inside = close < 0;
      at(open[0], true, true, close < 0 ? undefined : close);
      continue;
    }
    // A block comment may also start after code. Strings and line comments do not count.
    const code = line.replace(/"(?:[^"\\]|\\.)*"/g, (s) => " ".repeat(s.length)).replace(lang === "vhdl" ? /--.*/ : /\/\/.*/, "").replace(/\/\*.*?\*\//g, "");
    if (code.includes("/*")) inside = true;
    out.push(null);
  }
  return out;
}

/** What a line of WaveJSON opens and closes, and its text without strings and comments. */
const bare = (s: string) => s.replace(/(["'])(\w+)\1\s*:/g, "$2:").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\/.*|\/\*.*?\*\//g, " ");

export function findBlocks(text: string, lang: Lang): Block[] {
  if (lang === "text" || !/```\s*(wavedrom|mermaid)|\b(signal|reg|assign)["']?\s*:/i.test(text)) return [];
  const lines = commentLines(text, lang), out: Block[] = [];
  const same = (a: Line, b: Line | null): b is Line => !!b && a.inBlock === b.inBlock && !b.opens;
  const make = (kind: Block["kind"], first: number, last: number, body: Line[]): Block => {
    // Take off the comment marks and the spaces all lines share.
    const shared = Math.min(...body.filter((l) => l.text.trim()).map((l) => /^[ \t]*/.exec(l.text)![0].length));
    const pad = Number.isFinite(shared) ? body.find((l) => l.text.trim())!.text.slice(0, shared) : " ";
    const lead = body.find((l) => !l.opens)?.prefix ?? lines[first]!.prefix.replace(/\/\*+!?/, " *");
    return {
      kind, body: body.map((l) => l.text.slice(Math.min(shared, l.text.length)).trimEnd()).join("\n"), from: lines[first]!.from, to: lines[last]!.to,
      bodyFrom: body.length ? body[0].from : lines[last]!.from, bodyTo: body.length ? body[body.length - 1].to : lines[last]!.from, prefix: lead + pad, inBlock: lines[first]!.inBlock, doc: lines[first]!.prefix.endsWith("!"),
    };
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l) continue;
    const fence = /^\s*(`{3,})\s*(\w*)\s*$/.exec(l.text);
    if (fence) {
      let j = i + 1;
      while (same(l, lines[j] ?? null) && lines[j]!.text.trim() !== fence[1]) j++;
      if (!same(l, lines[j] ?? null)) continue;
      const kind = fence[2].toLowerCase();
      if (kind === "wavedrom" || kind === "mermaid") out.push(make(kind, i, j, lines.slice(i + 1, j) as Line[]));
      i = j;
    } else if (/^\s*\{/.test(l.text) && !l.opens) {
      // The keys of the outer object tell whether it is a diagram.
      let depth = 0, j = i, keys = "";
      for (; j < lines.length && (j === i || same(l, lines[j])); j++) {
        for (const c of bare(lines[j]!.text) + "\n") { if (/[{[]/.test(c)) depth++; else if (/[}\]]/.test(c)) depth--; if (depth === 1) keys += c; }
        if (depth <= 0) break;
      }
      if (depth !== 0 || !/(^|[{,\s])(signal|reg|assign)\s*:/.test(keys) || !/[}\]]\s*;?\s*$/.test(lines[j]?.text ?? "")) continue;
      out.push(make("wavedrom", i, j, lines.slice(i, j + 1) as Line[]));
      i = j;
    }
  }
  return out;
}

/** The text which replaces the body of a block. */
export function writeBody(b: Block, body: string): string {
  if (b.inBlock && body.includes("*/")) throw new Error('The diagram contains "*/", which would end the comment');
  const text = body.replace(/\r/g, "").split("\n").map((s) => (b.prefix + s).trimEnd()).join("\n");
  return b.bodyFrom === b.bodyTo ? text + "\n" : text;
}

/** A new block as documentation comment lines: WaveJSON as TerosHDL reads it, the rest in a fence. */
export function newBlock(kind: Block["kind"], body: string, lang: Lang, indent = ""): string {
  const mark = indent + (lang === "vhdl" ? "--! " : "//! "), write = (all: string[]) => all.map((s) => (mark + s).trimEnd()).join("\n");
  const plain = write(body.split("\n"));
  const [b] = kind === "wavedrom" ? findBlocks(plain, lang) : [];
  return b?.from === 0 && b.to === plain.length ? plain : write([`\`\`\`${kind}`, ...body.split("\n"), "```"]);
}
