library ieee;
use ieee.std_logic_1164.all;
use ieee.numeric_std.all;

-- UART transmitter, 8N1. Data is taken when valid and ready are both high.
-- ตัวส่ง UART แบบ 8N1 รับข้อมูลเมื่อ valid และ ready เป็น '1' พร้อมกัน
--
--! { signal: [
--!   { name: "clk",   wave: "p......" },
--!   { name: "valid", wave: "010...." },
--!   { name: "data",  wave: "x3x....", data: "0x55" },
--!   { name: "ready", wave: "1.0...." },
--!   { name: "txd",   wave: "1.03333", data: "b0 b1 b2 b3" }
--! ] }
entity uart_tx is
  generic (
    CLK_HZ : positive := 100_000_000;
    BAUD   : positive := 115_200
  );
  port (
    clk   : in  std_logic;
    rst   : in  std_logic;
    data  : in  std_logic_vector(7 downto 0);
    valid : in  std_logic;
    ready : out std_logic;
    txd   : out std_logic
  );
end entity uart_tx;

architecture rtl of uart_tx is
  --! ```mermaid
  --! stateDiagram-v2
  --!   [*] --> IDLE
  --!   IDLE --> START : valid
  --!   START --> SHIFT : tick
  --!   SHIFT --> STOP : tick, bit 7
  --!   STOP --> IDLE : tick
  --! ```
  type state_t is (IDLE, START, SHIFT, STOP);
  signal state : state_t := IDLE;
  signal count : natural range 0 to CLK_HZ / BAUD - 1 := 0;
  signal index : unsigned(2 downto 0) := (others => '0');
  signal shreg : std_logic_vector(7 downto 0) := x"00";
  signal tick  : std_logic;
begin
  ready <= '1' when state = IDLE else '0';
  tick  <= '1' when count = CLK_HZ / BAUD - 1 else '0';

  main : process (clk)
  begin
    if rising_edge(clk) then
      if rst = '1' or state = IDLE or tick = '1' then
        count <= 0;
      else
        count <= count + 1;
      end if;

      case state is
        when IDLE =>
          txd <= '1';
          if valid = '1' then
            shreg <= data;
            state <= START;
          end if;
        when START =>
          txd <= '0';
          if tick = '1' then
            state <= SHIFT;
          end if;
        when SHIFT =>
          txd <= shreg(0);
          if tick = '1' then
            shreg <= '1' & shreg(7 downto 1);
            index <= index + 1;
            if index = 7 then
              state <= STOP;
            end if;
          end if;
        when STOP =>
          txd <= '1';
          if tick = '1' then
            state <= IDLE;
          end if;
      end case;

      if rst = '1' then
        state <= IDLE;
        index <= (others => '0');
      end if;
    end if;
  end process main;
end architecture rtl;
