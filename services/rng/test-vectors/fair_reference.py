#!/usr/bin/env python3
"""Independent reference implementation of the gp-rng-fair-v1 provably-fair stream (standard library only).

Block i of the stream is HMAC-SHA256(serverSeed, UTF8(JSON array [version, clientSeed, roundId, purpose, drawSeq, i])).
Run `python3 fair_reference.py` to print the pinned test vectors used by services/rng/src/fair.test.ts as JSON.
"""
import hashlib
import hmac
import json

VERSION = 'gp-rng-fair-v1'


def message(client_seed, round_id, purpose, draw_seq, block):
    return json.dumps([VERSION, client_seed, round_id, purpose, draw_seq, block],
                      separators=(',', ':'), ensure_ascii=False).encode('utf-8')


class Stream:
    def __init__(self, server_seed, client_seed, round_id, purpose, draw_seq):
        assert len(server_seed) == 32
        self.args = (server_seed, client_seed, round_id, purpose, draw_seq)
        self.buf = b''
        self.block = 0
        self.reads = 0

    def read(self, n):
        self.reads += 1
        seed, c, r, p, d = self.args
        while len(self.buf) < n:
            self.buf += hmac.new(seed, message(c, r, p, d, self.block), hashlib.sha256).digest()
            self.block += 1
        out, self.buf = self.buf[:n], self.buf[n:]
        return out


def uniform_below(bound, read):
    if bound == 1:
        return 0
    bits = (bound - 1).bit_length()
    n_bytes = (bits + 7) // 8
    mask = (1 << bits) - 1
    while True:
        x = int.from_bytes(read(n_bytes), 'big') & mask
        if x < bound:
            return x


def draw_int(lo, hi, read):
    return lo + uniform_below(hi - lo + 1, read)


def shuffle(n, read):
    a = list(range(n))
    for i in range(n - 1, 0, -1):
        j = uniform_below(i + 1, read)
        a[i], a[j] = a[j], a[i]
    return a


def weighted_index(weights, read):
    r = uniform_below(sum(weights), read)
    for i, w in enumerate(weights):
        if r < w:
            return i
        r -= w
    raise AssertionError


SEED = bytes(range(32))

VECTORS = [
    dict(name='int', clientSeed='player-seed', roundId='round_1', purpose='spin', drawSeq=0,
         spec=dict(kind='int', purpose='spin', min=0, max=36)),
    dict(name='shuffle', clientSeed='cs:with:colons', roundId='r:1', purpose='deck', drawSeq=3,
         spec=dict(kind='shuffle', purpose='deck', n=10)),
    dict(name='weighted', clientSeed='abc', roundId='round-9', purpose='loot', drawSeq=7,
         spec=dict(kind='weighted', purpose='loot', weights=[5, 3, 1, 1])),
    dict(name='bytes', clientSeed='abc', roundId='round-9', purpose='raw', drawSeq=1000000,
         spec=dict(kind='bytes', purpose='raw', n=16)),
    dict(name='int-wide', clientSeed='wide-seed', roundId='round_2', purpose='lotto', drawSeq=5,
         spec=dict(kind='int', purpose='lotto', min=0, max=1000)),
    dict(name='int-negative', clientSeed='wide-seed', roundId='round_2', purpose='offset', drawSeq=6,
         spec=dict(kind='int', purpose='offset', min=-500, max=500)),
    dict(name='weighted-wide', clientSeed='wide-seed', roundId='round_2', purpose='tier', drawSeq=7,
         spec=dict(kind='weighted', purpose='tier', weights=[100, 100, 100, 100])),
]
# Draws whose first sample is rejected, so that they need a second read of the stream (see `reads` in the output).
for kind, seqs, spec in (
        ('int-rejected', (95, 34, 104), dict(kind='int', purpose='lotto', min=0, max=1000)),
        ('weighted-rejected', (2, 9, 10), dict(kind='weighted', purpose='tier', weights=[100, 100, 100, 100])),
        ('negative-rejected', (35, 41), dict(kind='int', purpose='offset', min=-500, max=500))):
    VECTORS += [dict(name=f'{kind}-{seq}', clientSeed='wide-seed', roundId='round_2', purpose=spec['purpose'], drawSeq=seq,
                     spec=spec) for seq in seqs]


def evaluate(spec, read):
    k = spec['kind']
    if k == 'int':
        return draw_int(spec['min'], spec['max'], read)
    if k == 'shuffle':
        return shuffle(spec['n'], read)
    if k == 'weighted':
        return weighted_index(spec['weights'], read)
    if k == 'bytes':
        return read(spec['n']).hex()
    raise ValueError(k)


if __name__ == '__main__':
    out = []
    for v in VECTORS:
        args = (SEED, v['clientSeed'], v['roundId'], v['purpose'], v['drawSeq'])
        first64 = Stream(*args).read(64).hex()
        stream = Stream(*args)
        result = evaluate(v['spec'], stream.read)
        out.append(dict(v, serverSeedHex=SEED.hex(), commitment=hashlib.sha256(SEED).hexdigest(),
                        message=message(v['clientSeed'], v['roundId'], v['purpose'], v['drawSeq'], 0).decode(),
                        first64=first64, result=result, reads=stream.reads))
    print(json.dumps(out, indent=1))
