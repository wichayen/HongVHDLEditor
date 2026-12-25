import { expect, it } from "vitest";
import { align, series } from "../src/textops";

it("lines up ports, assignments and comments", () => {
  expect(align(["  clk : in std_logic; -- clock", "  data_in : in std_logic_vector(7 downto 0) := x\"00\"; -- d", "", "  -- a : b"], "--")).toEqual(
    ["  clk     : in std_logic;                             -- clock", "  data_in : in std_logic_vector(7 downto 0) := x\"00\"; -- d", "", "  -- a : b"]);
  expect(align(["a <= b;", "long(i => 1) <= c when x <= y;"], "--")).toEqual(["a            <= b;", "long(i => 1) <= c when x <= y;"]);
  expect(align(["port map (a => b,", "  long => c);"], "--")).toEqual(["port map (a => b,", "  long      => c);"]);
  expect(align(["assign a = b;", "assign abc = d == e;", "x <= y;"], "//")).toEqual(["assign a   = b;", "assign abc = d == e;", "x <= y;"]);
});
it("does not change what is already in line", () => { const t = ["a    : in bit;", "long : out bit;"]; expect(align(t, "--")).toEqual(t); });
it("counts", () => {
  expect(series(3, 8, 1, 10, true)).toEqual(["08", "09", "10"]);
  expect(series(3, 14, 1, 16, false)).toEqual(["E", "F", "10"]);
  expect(series(3, -1, 1, 10, true)).toEqual(["-1", "00", "01"]);
});
