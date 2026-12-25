import { describe, expect, it } from "vitest";
import { instance, structure, tokenize } from "../src/scan";

const VHD = `library ieee;
use ieee.std_logic_1164.all;
-- a counter
-- with two lines
entity counter is
  generic (WIDTH : positive := 8; NAME : string := "a;b");
  port (
    clk, rst_n : in std_logic; -- clock
    en   : in  std_logic := '0';
    q    : out std_logic_vector(WIDTH-1 downto 0)
  );
end entity counter;

architecture rtl of counter is
  type state_t is (IDLE, RUN);
  type rec_t is record
    a : std_logic;
  end record;
  signal c : unsigned(WIDTH-1 downto 0);
  component fifo
    port (d : in std_logic);
  end component;
  function f(a : integer) return integer;
  function f(a : integer) return integer is
  begin
    if a > 0 then return 1; elsif a = 0 then return 2; else return 3; end if;
  end function;
begin
  main : process (clk)
  begin
    if clk'event and clk = '1' then
      case st is
        when IDLE => c <= (others => '0');
        when RUN => for i in 0 to 3 loop c(i) <= '1'; end loop;
      end case;
    end if;
  end process main;
  g : for i in 0 to 3 generate
    u : entity work.sub(rtl) generic map (N => 1) port map (a => b);
  end generate;
  h : if WIDTH = 8 generate
    v : fifo port map (d => clk);
  end generate h;
  q <= std_logic_vector(c);
end architecture rtl;
`;
const SV = `\`include "x.svh"
package p; typedef enum logic [1:0] {A, B} t; endpackage : p
module top import p::*; #(parameter int W = 8, parameter type T = logic [3:0], N = 2) (
  input  logic clk, rst_n,
  input  logic [W-1:0] d [4],
  output logic [W-1:0] q,
  axi_if.master bus
);
  \`ifdef SIM
  initial begin $display("end"); end
  \`endif
  function automatic logic [3:0] inc(input logic [3:0] a);
    return a + 4'd1;
  endfunction
  always_ff @(posedge clk or negedge rst_n) begin : seq
    if (!rst_n) q <= '0;
    else begin
      unique case (d[0]) 8'h00: q <= 1; default: q <= d[0]; endcase
    end
  end
  assign x = y;
  sub #(.W(W)) u_sub (.clk(clk), .q());
  sub2 u_arr [3:0] (.*);
  for (genvar i = 0; i < 3; i++) begin : g
    leaf u_leaf (.a(i));
  end
  import "DPI-C" function int c_fn(input int a);
endmodule
class c extends d; extern function void run(); function new(); endfunction endclass
function void c::run(); endfunction
`;
const names = (text: string, lang: "vhdl" | "systemverilog" | "verilog") => structure(text, lang).items.map((i) => `${"  ".repeat(i.depth)}${i.kind} ${i.name}`);
const foldLines = (text: string, lang: "vhdl" | "systemverilog") => structure(text, lang).folds.map((f) => [text.slice(0, f.from).split("\n").length, text.slice(0, f.to).split("\n").length]).filter(([a, b]) => b > a);

describe("VHDL", () => {
  it("lists design units, processes and instances", () => {
    expect(names(VHD, "vhdl")).toEqual(["entity counter", "architecture rtl of counter", "  component fifo", "  function f", "  process main", "  generate g", "    instance u : work.sub", "  generate h", "    instance v : fifo"]);
  });
  it("reads generics and ports", () => {
    const u = structure(VHD, "vhdl").units[0];
    expect(u.generics.map((g) => g.name)).toEqual(["WIDTH", "NAME"]);
    expect(u.ports).toEqual([
      { name: "clk", dir: "in", type: "std_logic" }, { name: "rst_n", dir: "in", type: "std_logic" }, { name: "en", dir: "in", type: "std_logic" }, { name: "q", dir: "out", type: "std_logic_vector(WIDTH-1 downto 0)" }]);
    expect(instance(u)).toContain("u_counter : entity work.counter\n  generic map (\n    WIDTH => WIDTH,");
  });
  it("folds what belongs together", () => {
    const f = foldLines(VHD, "vhdl"), line = (s: string) => VHD.split("\n").findIndex((l) => l.includes(s)) + 1;
    expect(f).toContainEqual([line("architecture rtl of"), line("end architecture")]);
    expect(f).toContainEqual([line("main : process"), line("end process")]);
    expect(f).toContainEqual([line("if clk'event"), line("    end if;\n".trimEnd())+0 || 0].map((x, i) => i ? VHD.split("\n").findIndex((l) => l === "    end if;") + 1 : x));
    expect(f).toContainEqual([3, 4]);
    expect(f).toContainEqual([line("type rec_t"), line("end record")]);
  });
  it("tells a character from an attribute", () => {
    expect(tokenize("clk'event and a = '1' and x'('0')", "vhdl").filter((t) => t.kind === "string").map((t) => t.text)).toEqual(["'1'", "'0'"]);
  });
});

describe("SystemVerilog", () => {
  it("lists modules, blocks and instances", () => {
    expect(names(SV, "systemverilog")).toEqual(["package p", "module top", "  initial initial", "  function inc", "  always_ff always_ff @(posedge clk or negedge rst_n)", "  instance u_sub : sub", "  instance u_arr : sub2", "  instance u_leaf : leaf", "class c", "  function new", "function c::run"]);
  });
  it("reads parameters and ports", () => {
    const u = structure(SV, "systemverilog").units[0];
    expect(u.generics.map((g) => g.name)).toEqual(["W", "T", "N"]);
    expect(u.ports.map((p) => `${p.dir} ${p.name}: ${p.type}`)).toEqual(["input clk: logic", "input rst_n: logic", "input d: logic [W-1:0]", "output q: logic [W-1:0]", "interface bus: axi_if.master"]);
    expect(instance(u)).toContain(".rst_n (rst_n),");
  });
  it("reads Verilog-1995 ports", () => {
    const u = structure("module m (a, b);\n input a;\n output [3:0] b;\n reg [3:0] b;\nendmodule\n", "verilog").units[0];
    expect(u.ports).toEqual([{ name: "a", dir: "input", type: "" }, { name: "b", dir: "output", type: "[3:0]" }]);
  });
  it("folds blocks and ifdefs", () => {
    const f = foldLines(SV, "systemverilog"), line = (s: string) => SV.split("\n").findIndex((l) => l.includes(s)) + 1;
    expect(f).toContainEqual([line("module top"), line("endmodule")]);
    expect(f).toContainEqual([line("`ifdef"), line("`endif")]);
    expect(f).toContainEqual([line("always_ff"), line("assign x") - 1]);
  });
});

it("survives broken code", () => {
  for (const [text, lang] of [[VHD, "vhdl"], [SV, "systemverilog"]] as const) for (let i = 0; i < text.length; i += 7) {
    structure(text.slice(0, i), lang); structure(text.slice(i), lang); structure(text.slice(0, i) + text.slice(i + 13), lang);
  }
});
