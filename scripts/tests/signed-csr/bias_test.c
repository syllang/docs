#include <assert.h>
#include "PixelCsr.h"

int main(void) {
    uint32_t word = SYL_PIXELCSR_TRANSFORM_RESET | SYL_PIXELCSR_TRANSFORM_IRQ_ENABLE_MASK;
    assert(syl_pixelcsr_transform_bias_decode(word) == -1);
    for (int v = -128; v <= 127; ++v) {
        uint32_t field = syl_pixelcsr_transform_bias_encode((int8_t)v);
        assert(field == (((uint32_t)v & 255u) << 8));
        word = (word & ~SYL_PIXELCSR_TRANSFORM_BIAS_MASK) | field;
        assert((word & ~SYL_PIXELCSR_TRANSFORM_BIAS_MASK) == 0x10080u);
        assert(syl_pixelcsr_transform_bias_decode(word) == v);
    }
    return 0;
}
