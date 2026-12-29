#!/usr/bin/env python3
"""Independent reference implementation of HMAC_DRBG (SHA-256), NIST SP 800-90A section 10.1.2 (standard library only).

Run `python3 -I hmac_drbg_reference.py`. It first checks itself against the NIST CAVP vectors next to it, then prints the
values pinned in services/rng/src/drbg.test.ts, which cover what those vectors do not: personalization and reseeding.
"""
import hashlib
import hmac
import json
import pathlib


class HmacDrbg:
    def __init__(self, seed_material):
        self.k, self.v = b'\x00' * 32, b'\x01' * 32
        self.update(seed_material)

    def mac(self, data):
        return hmac.new(self.k, data, hashlib.sha256).digest()

    def update(self, provided):
        for tag in (b'\x00', b'\x01') if provided else (b'\x00',):
            self.k = self.mac(self.v + tag + provided)
            self.v = self.mac(self.v)

    def generate(self, n, additional=b''):
        if additional:
            self.update(additional)
        out = b''
        while len(out) < n:
            self.v = self.mac(self.v)
            out += self.v
        self.update(additional)
        return out[:n]


if __name__ == '__main__':
    vectors = json.loads(pathlib.Path(__file__).with_name('hmac-drbg-sha256-nist.json').read_text())
    for vec in vectors:
        d = HmacDrbg(bytes.fromhex(vec['entropy'] + vec['nonce'] + (vec['pers'] or '')))
        for add in vec['add']:
            last = d.generate(len(vec['expected']) // 2, bytes.fromhex(add or ''))
        assert last.hex() == vec['expected'], vec['name']
    print(f'NIST CAVP vectors: {len(vectors)} of {len(vectors)} match')

    d = HmacDrbg(bytes(range(48)) + b'gp-rng')
    print('generate(64)               ', d.generate(64).hex())
    print('generate(33, extra-input)  ', d.generate(33, b'extra-input').hex())
    d.update(bytes(range(100, 132)))
    print('reseed, generate(16)       ', d.generate(16).hex())
    d.update(bytes(range(140, 172)) + b'reseed-extra')
    print('reseed + extra, generate(32)', d.generate(32).hex())
