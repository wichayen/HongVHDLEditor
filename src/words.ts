/** The languages this editor knows, and their words. */
export type Lang = "vhdl" | "verilog" | "systemverilog" | "text";
export const LANG_NAMES: Record<Lang, string> = { vhdl: "VHDL", verilog: "Verilog", systemverilog: "SystemVerilog", text: "Plain text" };

export function langOf(name: string): Lang {
  const ext = /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase() ?? "";
  return ({ vhd: "vhdl", vhdl: "vhdl", vho: "vhdl", vht: "vhdl", v: "verilog", vh: "verilog", vo: "verilog", vt: "verilog", sv: "systemverilog", svh: "systemverilog", svp: "systemverilog" } as Record<string, Lang>)[ext] ?? "text";
}

const set = (s: string) => new Set(s.trim().split(/\s+/));

const VHDL_KEYWORDS = set(`abs access after alias all and architecture array assert attribute begin block body buffer bus case component
configuration constant context disconnect downto else elsif end entity exit file for force function generate generic group guarded if impure
in inertial inout is label library linkage literal loop map mod nand new next nor not null of on open or others out package parameter port postponed
procedure process protected pure range record register reject release rem report return rol ror select severity shared signal sla sll sra srl
subtype then to transport type unaffected units until use variable wait when while with xnor xor`);
const VHDL_TYPES = set(`bit bit_vector boolean character integer natural positive real time string line text side severity_level delay_length
std_logic std_ulogic std_logic_vector std_ulogic_vector signed unsigned u_signed u_unsigned sfixed ufixed float`);
const VHDL_BUILTINS = set(`rising_edge falling_edge to_integer to_unsigned to_signed to_stdlogicvector to_bitvector resize shift_left shift_right
rotate_left rotate_right std_match to_x01 is_x to_01 conv_integer conv_std_logic_vector now ieee std work std_logic_1164 numeric_std textio true false
note warning error failure write writeline read readline endfile to_string to_hstring maximum minimum`);

const V_KEYWORDS = set(`always and assign automatic begin buf bufif0 bufif1 case casex casez cell cmos config deassign default defparam design
disable edge else end endcase endconfig endfunction endgenerate endmodule endprimitive endspecify endtable endtask event for force forever fork
function generate genvar highz0 highz1 if ifnone incdir include initial inout input instance join large liblist library localparam macromodule
medium module nand negedge nmos nor noshowcancelled not notif0 notif1 or output parameter pmos posedge primitive pull0 pull1 pulldown pullup
pulsestyle_ondetect pulsestyle_onevent rcmos release repeat rnmos rpmos rtran rtranif0 rtranif1 scalared showcancelled small specify specparam
strong0 strong1 supply0 supply1 table task tran tranif0 tranif1 use vectored wait weak0 weak1 while xnor xor`);
const V_TYPES = set(`integer real realtime reg signed time tri tri0 tri1 triand trior trireg unsigned wand wire wor`);
const SV_KEYWORDS = set(`accept_on alias always_comb always_ff always_latch assert assume before bind bins binsof break checker class clocking
constraint context continue cover covergroup coverpoint cross dist do endchecker endclass endclocking endgroup endinterface endpackage
endprogram endproperty endsequence enum eventually expect export extends extern final first_match foreach forkjoin global iff ignore_bins
illegal_bins implements implies import inside interconnect interface intersect join_any join_none let local matches modport new nexttime null
package packed priority program property protected pure rand randc randcase randsequence ref reject_on restrict return s_always s_eventually
s_nexttime s_until s_until_with sequence soft solve static strong struct super sync_accept_on sync_reject_on tagged this throughout timeprecision
timeunit type typedef union unique unique0 until until_with untyped virtual wait_order weak wildcard with within`);
const SV_TYPES = set(`bit byte chandle int logic longint nettype shortint shortreal string uwire var void mailbox semaphore process`);

const join = (...s: Set<string>[]) => new Set(s.flatMap((x) => [...x]));
export interface Words { keywords: Set<string>; types: Set<string>; builtins: Set<string> }
export const WORDS: Record<Lang, Words> = {
  vhdl: { keywords: VHDL_KEYWORDS, types: VHDL_TYPES, builtins: VHDL_BUILTINS },
  verilog: { keywords: V_KEYWORDS, types: V_TYPES, builtins: new Set() },
  systemverilog: { keywords: join(V_KEYWORDS, SV_KEYWORDS), types: join(V_TYPES, SV_TYPES), builtins: new Set() },
  text: { keywords: new Set(), types: new Set(), builtins: new Set() },
};
