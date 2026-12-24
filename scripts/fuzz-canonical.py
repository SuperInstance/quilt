"""Random JSON documents and their hashes, from quilt-rust's Python port.

Called by fuzz-canonical.mjs. Prints one `text <TAB> sha256` per line.
Arguments: path to a quilt-rust checkout, seed, count.
"""
import importlib.util
import json
import random
import struct
import sys

sys.dont_write_bytecode = True  # leave the checkout as we found it
root, seed, count = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
spec = importlib.util.spec_from_file_location("ledger", f"{root}/bindings/python/quilt/ledger.py")
ledger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ledger)

rng = random.Random(seed)
# Both sides of every place where a port could switch spelling or lose a digit.
EDGE_FLOATS = [0.0, -0.0, 40.0, 1e-5, 9.999999999999999e-6, 9999999999999998.0, 1e16, 1e21, 2.0**53, 5e-324]
EDGE_INTS = [0, 2**53 - 1, 2**53, 2**53 + 1, -(2**53) - 1, 2**64 - 1, -(2**63)]
PLANES = [(0, 0x7F), (0x80, 0xD7FF), (0xE000, 0xFFFF), (0x10000, 0x10FFFF)]


def any_float():
    while True:  # every bit pattern except NaN and the infinities
        x = struct.unpack("<d", rng.randbytes(8))[0]
        if x - x == 0:
            return x


def text():
    return "".join(chr(rng.randint(*rng.choice(PLANES))) for _ in range(rng.randint(0, 5)))


LEAVES = [
    any_float,
    lambda: rng.uniform(-1, 1) * 10 ** rng.randint(-8, 20),
    lambda: rng.choice(EDGE_FLOATS),
    lambda: rng.choice(EDGE_INTS),
    lambda: rng.randint(-(2**63), 2**64 - 1),
    lambda: rng.randint(-99, 99),
    text,
    lambda: rng.choice([None, True, False]),
]


def value(depth=0):
    kind = rng.random() if depth < 4 else 1
    if kind < 0.2:
        return [value(depth + 1) for _ in range(rng.randint(0, 5))]
    if kind < 0.5:
        return {text(): value(depth + 1) for _ in range(rng.randint(0, 6))}
    return rng.choice(LEAVES)()


for _ in range(count):
    doc = value()
    digest = ledger.sha256_hex(ledger.canonical_json(doc).encode("utf-8"))
    print(json.dumps(doc), digest, sep="\t")
