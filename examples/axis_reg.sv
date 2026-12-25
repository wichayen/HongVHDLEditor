// One register stage for an AXI4-Stream.
/*
 * ```mermaid
 * flowchart LR
 *   S[s_axis] --> R[(register)] --> M[m_axis]
 *   M -. m_tready .-> S
 * ```
 */
module axis_reg #(
  parameter int WIDTH = 32
) (
  input  logic             clk,
  input  logic             rst_n,
  input  logic [WIDTH-1:0] s_tdata,
  input  logic             s_tvalid,
  output logic             s_tready,
  output logic [WIDTH-1:0] m_tdata,
  output logic             m_tvalid,
  input  logic             m_tready
);
  //! { signal: [
  //!   { name: "clk",      wave: "p....." },
  //!   { name: "s_tvalid", wave: "01.0.." },
  //!   { name: "s_tdata",  wave: "x34x..", data: ["A", "B"] },
  //!   { name: "m_tvalid", wave: "0.1.0." },
  //!   { name: "m_tdata",  wave: "x.34x.", data: ["A", "B"] }
  //! ] }
  assign s_tready = m_tready || !m_tvalid;

  // The "timing" part is read by the timing editor, which checks setup and hold.
  //! {
  //!   signal: [
  //!     { name: "clk",      wave: "P...", node: ".AB" },
  //!     { name: "m_tvalid", wave: "01..", node: ".C" },
  //!     { name: "s_tready", wave: "10..", node: ".D" }
  //!   ],
  //!   config: { hscale: 3 },
  //!   timing: {
  //!     unit: "ns", slot: 10, snap: 0.5,
  //!     relations: [
  //!       { type: "delay", name: "tCO", from: "A", to: "C", min: 0.5, max: 1.5 },
  //!       { type: "delay", name: "tPD", from: "C", to: "D", min: 1, max: 4 },
  //!       { type: "setup", name: "tSU", from: "D", to: "B", min: 2 }
  //!     ]
  //!   }
  //! }
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      m_tvalid <= 1'b0;
      m_tdata  <= '0;
    end else if (s_tready) begin
      m_tvalid <= s_tvalid;
      m_tdata  <= s_tdata;
    end
  end
endmodule
