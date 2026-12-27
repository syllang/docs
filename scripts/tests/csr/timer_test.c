#include "TimerCsr.h"

_Static_assert(SYL_TIMERCSR_CONTROL_RESET == 0x1230u, "control reset");
_Static_assert(SYL_TIMERCSR_STATUS_OFFSET == 4u, "status byte offset");

int main(void) {
    uint32_t clear = (5u << SYL_TIMERCSR_STATUS_EVENTS_SHIFT)
                     & SYL_TIMERCSR_STATUS_EVENTS_MASK;
    return clear == 0x280u ? 0 : 1;
}
