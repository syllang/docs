// Port-driven simulations never enter the five unused one-hot states.
module RecoveryBench;
  reg clk = 0, rst = 0, cancel = 0;
  reg start = 1, finish = 1, accept = 1;
  wire [2:0] status;
  JobController dut (.*);

  initial begin
    for (integer code = 0; code < 8; code = code + 1) begin
      if (code != 1 && code != 2 && code != 4) begin
        dut.phase = code[2:0];
        #1 if (status !== code[2:0]) $fatal;
        #4 clk = 1;
        #1 $display("%b -> %b", code[2:0], status);
        #4 clk = 0;
      end
    end
    $finish(0);
  end
endmodule
