import { describe, expect, it } from "vitest";
import { findBlocks, newBlock, writeBody } from "../src/blocks";

const apply = (text: string, i: number, body: string, lang: "vhdl" | "systemverilog" = "vhdl") => { const b = findBlocks(text, lang)[i]; return text.slice(0, b.bodyFrom) + writeBody(b, body) + text.slice(b.bodyTo); };

describe("diagrams in comments", () => {
  const vhd = "entity a is\n  -- ```wavedrom\n  -- { signal: [\n  --   { name: \"clk\", wave: \"p..\" }\n  -- ] }\n  -- ```\nend;\n--! ```mermaid\n--! graph LR\n--!   A-->B\n--! ```\n";
  it("finds fenced VHDL comments", () => {
    const b = findBlocks(vhd, "vhdl");
    expect(b.map((x) => x.kind)).toEqual(["wavedrom", "mermaid"]);
    expect(b[0].body).toBe('{ signal: [\n  { name: "clk", wave: "p.." }\n] }');
    expect(b[0].prefix).toBe("  -- ");
    expect(b[1].body).toBe("graph LR\n  A-->B");
  });
  it("writes back what it read", () => {
    expect(apply(vhd, 0, findBlocks(vhd, "vhdl")[0].body)).toBe(vhd);
    expect(findBlocks(apply(vhd, 0, "{ a: 1 }\n\n{}"), "vhdl")[0].body).toBe("{ a: 1 }\n\n{}");
  });
  it("finds line and block comments of Verilog", () => {
    const sv = "// ```wavedrom\n// {signal:[]}\n// ```\n/* ```mermaid\n * graph TD\n * ``` */\n/*\n```wavedrom\n{ signal: [] }\n```\n*/\nmodule m; /* x\n// ```mermaid\n*/ endmodule\n";
    const b = findBlocks(sv, "systemverilog");
    expect(b.map((x) => [x.kind, x.body])).toEqual([["wavedrom", "{signal:[]}"], ["mermaid", "graph TD"], ["wavedrom", "{ signal: [] }"]]);
    b.forEach((x, i) => expect(apply(sv, i, x.body, "systemverilog")).toBe(sv));
    expect(() => writeBody(b[1], "a */ b")).toThrow();
  });
  it("finds WaveJSON without a fence", () => {
    const t = "--! { signal: [\n--!   { name: \"a]\", wave: \"01\" }\n--! ] }\n--! more text\nentity e is\n";
    const [b] = findBlocks(t, "vhdl");
    expect(b.body).toBe('{ signal: [\n  { name: "a]", wave: "01" }\n] }');
    expect(apply(t, 0, b.body)).toBe(t);
    expect(findBlocks("-- { signal: [\nentity e is\n", "vhdl")).toEqual([]);
  });
  it("finds the keys of WaveJSON on later lines, quoted, or after others", () => {
    const body = '{\n  "head": { "text": "a } b" }, // it\'s {\n\n  "signal": [\n    { "name": "clk", "wave": "p.." }\n  ]\n}';
    for (const [lang, mark] of [["vhdl", "--!"], ["systemverilog", "//!"]] as const) {
      const t = body.split("\n").map((s) => `${mark} ${s}`.trimEnd()).join("\n") + "\n";
      expect(findBlocks(t, lang).map((b) => b.body)).toEqual([body]);
      expect(apply(t, 0, body, lang as "vhdl")).toBe(t);
    }
    expect(findBlocks("--! {reg: [\n--!   { bits: 8 }\n--! ]}\n", "vhdl")).toHaveLength(1);
    expect(findBlocks("--! {\n--!   note: { signal: 1 }\n--! }\n--! { a, b }\n", "vhdl")).toEqual([]);
  });
  it("tells documentation comments from others", () => {
    const doc = (t: string, lang: "vhdl" | "verilog") => findBlocks(t, lang).map((b) => b.doc);
    expect(doc("--! { signal: [] }\n-- text\n-- { signal: [] }\n", "vhdl")).toEqual([true, false]);
    expect(doc("//! ```mermaid\n//! graph LR\n//! ```\n/*! ```mermaid\n * graph LR\n * ``` */\n/* ```mermaid\n * graph LR\n * ``` */\n", "verilog")).toEqual([true, true, false]);
  });
  it("fills an empty block and leaves unclosed ones alone", () => {
    const t = "// ```wavedrom\n// ```\n";
    expect(apply(t, 0, "{}", "systemverilog")).toBe("// ```wavedrom\n// {}\n// ```\n");
    expect(findBlocks("-- ```wavedrom\n-- {}\nx <= y;\n", "vhdl")).toEqual([]);
  });
  it("makes new blocks", () => {
    const t = newBlock("wavedrom", "{ signal: [] }", "vhdl", "  ");
    expect(t).toBe("  --! { signal: [] }");
    expect(findBlocks(t, "vhdl")).toHaveLength(1);
    expect(newBlock("mermaid", "graph LR", "verilog")).toBe("//! ```mermaid\n//! graph LR\n//! ```");
    // WaveJSON which is not recognised on its own gets a fence.
    expect(newBlock("wavedrom", "// note\n{ signal: [] }", "vhdl")).toBe("--! ```wavedrom\n--! // note\n--! { signal: [] }\n--! ```");
  });
  it("keeps CRLF out of the body", () => { expect(findBlocks("-- ```mermaid\r\n-- a\r\n-- ```\r\n", "vhdl")[0].body).toBe("a"); });
});
