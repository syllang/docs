module BiasTest;
    reg clk = 0, rst, bus_req_valid, bus_rsp_ready, bus_write, busy, done_set;
    reg [7:0] bus_addr;
    reg [31:0] bus_wdata;
    reg [3:0] bus_wstrb;
    wire bus_req_ready, bus_rsp_valid, bus_err, start, done, enabled;
    wire [31:0] bus_rdata;
    wire [7:0] gain, raw;
    wire [15:0] extended;
    Top dut(.*);

    integer vectors;
    initial begin
        vectors = $fopen("drive_test.txt", "r");
        if (!vectors) $fatal(1, "missing input vectors");
        while ($fscanf(vectors, "%d %d %d %d %d %d %d %d %d",
            rst, bus_req_valid, bus_rsp_ready, bus_addr, bus_write,
            bus_wdata, bus_wstrb, busy, done_set) == 9) begin
            #1 clk = 1;
            #1 clk = 0;
            #1 $display("sample %0d %0d %0d %0d %0d %0d %0d %0d %0d %0d",
                bus_req_ready, bus_rsp_valid, bus_err, bus_rdata,
                start, done, enabled, gain, raw, extended);
        end
        $fclose(vectors);
    end
endmodule
