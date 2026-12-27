include!("TimerCsr.rs");

fn main() {
    assert_eq!(SYL_TIMERCSR_CONTROL_RESET, 0x1230);
    assert_eq!(SYL_TIMERCSR_STATUS_OFFSET, 4);
    let clear = (5u32 << SYL_TIMERCSR_STATUS_EVENTS_SHIFT)
        & SYL_TIMERCSR_STATUS_EVENTS_MASK;
    assert_eq!(clear, 0x280);
}
