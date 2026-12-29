module midpoint_tb;
    Midpoint dut();
    initial begin
        #1;
        $display("total=%b", dut.total);
        $display("floor_code=%b", dut.floor_code);
        $display("zero_code=%b", dut.zero_code);
        $display("late_code=%b", dut.late_code);
    end
endmodule
