import sys
from pathlib import Path

a = -(1 << 63)
b = -3
total = a + b
wrapped = (total + (1 << 63)) % (1 << 64) - (1 << 63)
toward_zero = total // 2 if total >= 0 else -((-total) // 2)
expected = {
    "total": (total, 65),
    "floor_code": (total // 2, 64),
    "zero_code": (toward_zero, 64),
    "late_code": (wrapped // 2, 64),
}

lines = Path(sys.argv[1]).read_text().splitlines()
for name, (value, width) in expected.items():
    raw = value % (1 << width)
    bits = format(raw, f"0{width}b")
    found = [line for line in lines if line.startswith(name + "=")]
    if found != [f"{name}={bits}"]:
        raise SystemExit(f"{name} expected {bits}, got {found}")
    print(name, value, hex(raw))
