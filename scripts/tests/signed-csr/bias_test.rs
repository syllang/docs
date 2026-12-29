include!("generated/PixelCsr.rs");

fn main() {
    let mut word = SYL_PIXELCSR_TRANSFORM_RESET | SYL_PIXELCSR_TRANSFORM_IRQ_ENABLE_MASK;
    assert_eq!(syl_pixelcsr_transform_bias_decode(word), -1);
    for v in i8::MIN..=i8::MAX {
        let field = syl_pixelcsr_transform_bias_encode(v);
        assert_eq!(field, u32::from(v.to_ne_bytes()[0]) << 8);
        word = (word & !SYL_PIXELCSR_TRANSFORM_BIAS_MASK) | field;
        assert_eq!(word & !SYL_PIXELCSR_TRANSFORM_BIAS_MASK, 0x10080);
        assert_eq!(syl_pixelcsr_transform_bias_decode(word), v);
    }
}
