# Provably fair draws — protocol `gp-rng-fair-v1`

This document is the public specification of how provably-fair draws are derived. It contains everything needed to recompute a draw independently once the server seed is revealed.

**Status.** The verification algorithm (sections 2–5: inputs, byte stream encoding, value derivation, verification) is final for protocol version `gp-rng-fair-v1`. The draw service (`services/rng`) implements the lifecycle of section 1 and the log of section 7; sections 1 and 6 state what it is required to do.

**Scope.** Only draws made in *fair mode* are player-verifiable. Draws made in the standard (non-fair) mode are **not** player-verifiable; they are covered by the platform's audit log instead.

## 1. Lifecycle (service requirements)

The draw service MUST follow this lifecycle:

| Step | What happens | Endpoint |
|---|---|---|
| 1. Commit | The server generates a random 32-byte server seed and stores it sealed. It returns only the commitment `SHA-256(server seed)` (64 lowercase hex characters). The request cannot contain a client seed; one is refused. | `POST /v1/rounds/:roundId/commit`, no body → `{ commitment }` |
| 2. Publish | The operator shows the commitment to the player. | |
| 3. Client seed | The player supplies a client seed, after having seen the commitment. It is stored once and is final. | `POST /v1/rounds/:roundId/client-seed`, `{ clientSeed }` → `{ clientSeed }` |
| 4. Play | Every fair draw in the round is derived from the server seed, the client seed, the round id, the draw's `purpose` and a draw sequence number `drawSeq`, unique per (round, purpose); the service does not enforce that the numbers are contiguous. Fair draws are refused until the client seed is set. | `POST /v1/draws`, `mode: "fair"` |
| 5. Close | No further draws are made with this seed. | `POST /v1/rounds/:roundId/close`, no body → `{ state }` |
| 6. Reveal | Only after the round is closed, the server seed is revealed (64 hex characters). The player checks that `SHA-256(revealed seed)` equals the commitment received in step 2, then recomputes each draw. | `POST /v1/rounds/:roundId/reveal`, no body → `{ serverSeed, commitment, clientSeed }` |

### Why the order matters

- **The server is bound first.** The server seed is fixed, and its hash is out, before the client seed exists. If the server knew the client seed first, it could try many server seeds, compute the outcomes of each, and commit to one that suits it. The revealed seed would still match the commitment, so the player could not notice.
- **The player is bound second.** The client seed is final before the first draw, so it cannot be changed to suit outcomes already seen.

**What the player must do.** The order is only worth something to a player who sees it: note the commitment *before* supplying the client seed, and supply a seed of one's own that the server could not predict. A commitment first shown afterwards, or a client seed assigned by the server, proves nothing about the choice of the server seed. The service enforces the order of the requests it receives; that the commitment really reaches the player in between is the duty of the game front end.

The game engine adds one more step around this order: it puts the round on hold in the RNG service before the player can see it, and releases it only after the client seed is stored and betting has ended. Until then the service refuses every draw of the round. Otherwise a player could set a client seed of their own choice early, ask for the draw, and bet on what it gives.

### Details

- Repeating `commit` returns the same commitment. Repeating `client-seed` with the same value succeeds while the round is open; another value is refused with `IDEMPOTENCY_CONFLICT`, and after closing any value is refused with `INVALID_STATE`.
- A round can be closed and revealed without ever having a client seed. `reveal` then returns `clientSeed: null`, which means that **no fair draws were made** in it. The verifier returns "not verified" for every value claimed for such a round, and the audit reports a logged fair draw whose round has no client seed.

## 2. Inputs and constraints

| Field | Constraint |
|---|---|
| server seed | exactly 32 bytes (64 hex characters when revealed) |
| client seed | `^[A-Za-z0-9_.:=+/-]{1,128}$` |
| roundId | `^[A-Za-z0-9_.:-]{1,100}$` |
| purpose | `^[A-Za-z0-9_.:-]{1,100}$` |
| drawSeq | integer, 0 to 1,000,000 inclusive; unique per (round, purpose); the service does not enforce contiguity (see section 6) |

Inputs outside these constraints, including a `null` client seed, are rejected; the verifier returns "not verified".

## 3. Byte stream

The draw uses an infinite byte stream made of 32-byte blocks. Block `i` (`i` = 0, 1, 2, …) is

```
block_i = HMAC-SHA256(key = server seed (32 raw bytes),
                      msg = UTF-8( JSON array [ "gp-rng-fair-v1", clientSeed, roundId, purpose, drawSeq, i ] ))
```

The JSON array is written compactly (no whitespace): strings in double quotes, `drawSeq` and `i` as decimal integers. Because every permitted character is ASCII and none needs JSON escaping, the message is plain ASCII. A JSON array of strings and integers is injective, so fields containing `:` or digits cannot be confused with neighbouring fields. The protocol version string provides domain separation and versioning.

The stream is `block_0 || block_1 || …`. Draws consume bytes from the front of the stream in order; the result does not depend on how reads are chunked.

### Worked example

Server seed = bytes `00 01 02 … 1f` (hex `000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f`), commitment `630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd`.
clientSeed `player-seed`, roundId `round_1`, purpose `spin`, drawSeq `0`.

Message for block 0: `["gp-rng-fair-v1","player-seed","round_1","spin",0,0]`

First 64 bytes of the stream (hex):
`1c29ea0f6de155a0d62696f772f208e6a9dcb94cb3723db1e693dbdca130712355f2aae9bbac5475f598b0b89cd9d52bfd2d95ccc7a6104ae350520bf5e0712d`

Draw `int` with min 0, max 36 gives **28**.

More vectors and an independent reference implementation: `services/rng/test-vectors/fair_reference.py`.

## 4. Deriving values

**Uniform integer below `bound` (mask-and-reject).** If `bound` is 1 the result is 0 and no bytes are consumed. Otherwise: `bits = bit_length(bound - 1)`, `nBytes = ceil(bits / 8)`, `mask = 2^bits - 1`. Repeat: read `nBytes` bytes, interpret them as a big-endian unsigned integer, AND with `mask`; if the value is `< bound` return it, otherwise discard it and read again. This has no modulo bias.

If 128 consecutive samples of one integer are rejected, the draw is aborted with an error; it is never derived again in another way. Each sample is rejected with probability below 1/2, so this has a probability below 2^-128 and in practice means that the source is broken.

**`int` (min, max inclusive).** `min + uniform_below(max - min + 1)`.

**`shuffle` (n).** Start with `a = [0, 1, …, n-1]`. For `i` from `n-1` down to `1`: `j = uniform_below(i + 1)`; swap `a[i]` and `a[j]`. The result is `a`.

**`weighted` (positive integer weights).** `r = uniform_below(sum(weights))`. For each index `k` in order: if `r < weights[k]` return `k`, else `r -= weights[k]`. Integer arithmetic only.

**`bytes` (n).** The next `n` bytes of the stream, hex-encoded in lowercase.

**Limits.** A request outside these limits is refused before anything is derived, and the verifier returns "not verified": `shuffle` n from 1 to 10,000; `weighted` 1 to 1,000 weights, each a positive integer, with a sum of at most 2^53 − 1; `bytes` n from 1 to 1,024.

## 5. Verifying a draw (Python 3, standard library)

```python
import hashlib, hmac, json

def stream(seed, client_seed, round_id, purpose, draw_seq):
    buf, i = b'', 0
    def read(n):
        nonlocal buf, i
        while len(buf) < n:
            msg = json.dumps(["gp-rng-fair-v1", client_seed, round_id, purpose, draw_seq, i],
                             separators=(',', ':'), ensure_ascii=False).encode('utf-8')
            buf += hmac.new(seed, msg, hashlib.sha256).digest()
            i += 1
        out, buf = buf[:n], buf[n:]
        return out
    return read

def uniform_below(bound, read):
    if bound == 1:
        return 0
    bits = (bound - 1).bit_length()
    nb, mask = (bits + 7) // 8, (1 << bits) - 1
    while True:
        x = int.from_bytes(read(nb), 'big') & mask
        if x < bound:
            return x

def shuffle(n, read):
    a = list(range(n))
    for i in range(n - 1, 0, -1):
        j = uniform_below(i + 1, read)
        a[i], a[j] = a[j], a[i]
    return a

seed_hex = "<revealed server seed>"
commitment = "<commitment you noted before supplying the client seed>"
seed = bytes.fromhex(seed_hex)
assert len(seed) == 32 and hashlib.sha256(seed).hexdigest() == commitment

read = stream(seed, "<client seed>", "<round id>", "<purpose>", 0)
print(shuffle(10, read))                    # or: lo + uniform_below(hi - lo + 1, read)
```

## 6. Security notes (service requirements)

The draw service MUST satisfy the following.

- The commitment MUST be `SHA-256(server seed)` over the 32 raw bytes, published before the client seed is requested, so the server is bound to the seed without revealing it.
- The server seed MUST be sealed at rest (AES-256-GCM, bound to the round id as associated data) and released only after the round is closed, so it cannot be used to predict draws in an open round.
- The server seed MUST be generated and committed before the client seed is known to the server, so the server cannot select a favourable stream after seeing it. The client seed MUST be set before the first fair draw and never change. Players should use a client seed of their own.
- Each round MUST use its own server seed; a revealed seed MUST never be reused for later rounds.
- Standard (non-fair) mode draws are **not** player-verifiable. They MUST be recorded in the audit log and reviewed through that mechanism.

- The game layer MUST fix, in **published game rules and before the client seed is requested**: the `roundId`, each `purpose`, each draw's spec, the **order** of the draws and the starting `drawSeq` (0, contiguous per purpose). The service does not enforce contiguity and has no registered draw plan today (see "What the player can and cannot rely on").

### What the player can and cannot rely on

*Can rely on* (for a fair draw, after the reveal):

- the server seed was fixed before the client seed existed, so the server could not search for a seed that suits the client seed;
- every fair value for a given (client seed, round id, purpose, drawSeq, spec) is fully determined and can be recomputed by the player;
- `SHA-256(revealed seed)` equals the commitment the player noted.

*Cannot rely on, and must check or leave to the published rules:* which `purpose`, `drawSeq` and spec a value is shown under. Once the client seed is set, the operator can evaluate the round for **any** `purpose`, `drawSeq` or spec and present whichever label suits it. Reproduced through the API alone: draw an int 0..36 with purpose `spin` for `drawSeq` 0, 1, 2, … until 13 appears (24 draws); after close and reveal, `verifyFairDraw` is true for that draw and the audit is ok. An operator holding the seal key and database read access could also search offline and log only the chosen draw. The operator can also abandon a round after seeing the client seed. The extra draws are visible only in the operator's own log, which the player does not see. The commitment alone therefore does not make a game fair; "everything else can be recomputed" is true only of a value under a label the rules fixed in advance.

The player, or an auditor, MUST therefore treat each of these as a failure: a gap in `drawSeq` for a purpose, extra draws for the round, a spec that the rules do not allow, and a round that was never closed and revealed. The ORDER of draws and the starting `drawSeq` must be fixed by the published rules.

The service does not enforce contiguity, and a draw plan is not registered with it at commit time. `GET /v1/rounds/:roundId/draws` returns every draw that was logged for a round, so an auditor can compare them with the plan. The list is only as trustworthy as the operator's log. The game engine (`services/rgs`) stores its draw plan before the client seed exists, returns it to the caller together with the commitment, and its verifier reports any difference between the plan and that list.

For a standard draw the player trusts the operator, including everyone who can write to the operator's database. The log of section 7 does not remove that trust; see "What the chains do not prove".

## 7. What the server logs

Every draw, standard or fair, is appended to a hash-chained log that the database refuses to update, delete or truncate. The log never contains a server seed, a player id or a bet. One entry holds:

| Field | Meaning |
|---|---|
| `drawId`, `roundId`, `purpose`, `drawSeq`, `mode` | identity of the draw; `mode` is `standard` or `fair` |
| `requestHash` | SHA-256 of the canonical JSON (sorted keys, no whitespace) of `{drawSeq, mode, roundId, spec}`; the request `spec` itself is stored next to it |
| `value` | the drawn value |
| `roundCommitment`, `clientSeed` | fair draws: the round's published commitment and client seed, copied when the draw was made; standard draws: `null` |
| `reseedEventId` | standard draws: the id of the reseed (below) the value was drawn under; fair draws: `null` |
| `createdAt` | UTC time, ISO 8601 with milliseconds |
| `prevHash`, `hash` | the chain |

```
hash = SHA-256( UTF-8( JSON array [ prevHash, drawId, roundId, purpose, drawSeq, mode, requestHash, value,
                                    roundCommitment, clientSeed, reseedEventId, createdAt ] ))
```

The array is written compactly, as in section 3. `prevHash` is the `hash` of the entry before it, and 64 zeros for the first. Because the commitment and the client seed are part of the hash, changing them on the round after a draw was made is detected by the audit.

Every (re)seed of the standard-mode generator is logged in a second chain, as the SHA-256 commitment of the seed: `hash = SHA-256(JSON [prevHash, eventId, reason, commitment, createdAt])`. `eventId` is a 128-bit id, one per reseed, derived by SHA-256 from random bytes and the identity of the process; `createdAt` is when the seed was applied. After a database outage an event can be stored later than that, so `createdAt` is not always increasing along the chain.

A reseed is recorded before the first value is drawn from the new seed. While it cannot be recorded, the generator refuses to draw. Because every standard draw names its reseed, the audit reports any draw whose reseed is not in the log, or is dated more than 5 seconds after the draw. The end of this chain is stored too (`reseed_head`), so removing its newest entries is detected.

### Gaps in `seq` are normal

Each entry also has a database sequence number, `seq`. It gives the order of the entries and nothing else. A transaction that is rolled back (a timeout, a lost connection, a refused request) keeps the number it took, so `seq` can jump, for example from 41 to 43, without any draw missing. The ids of the reseed log behave the same way.

Auditors MUST NOT infer a missing entry from a gap, or completeness from the absence of gaps. Completeness is verified through the chain: walk the entries in `seq` order, recompute every `hash`, check that every `prevHash` equals the `hash` before it, and check that the last `hash` equals the stored chain head. A removed, inserted, reordered or edited entry breaks a link; removing entries at the end leaves a head that no longer matches.

### What the chains do not prove

The chains have no secret key, so they prove nothing against somebody who can write to the database. The audit does not detect:

1. **A standard draw decided in advance.** With no more than the database rights of the service itself, a writer can append a correctly hashed entry with a chosen value for a draw that has not been made yet. The service then returns that value when the draw is requested.
2. A whole chain rewritten together with its stored head (this and 4 take an owner of the database, who can disable the triggers).
3. A round closed or revealed with a false time. State changes of a round are not part of any hash.
4. A round without fair draws that was deleted or replaced. Rounds can also be fabricated as a whole, with fair draws that fit; such a round verifies, but no player received its commitment beforehand.
5. Entries in the reseed log for seeds that were never used.

**The order commit → client seed.** The round records when its client seed was set (`client_seed_at`, from the service clock; the database freezes it once set and refuses a round inserted with a client seed). The audit reports a fair draw dated more than 5 seconds before that time. The time is recorded, not hash-chained: it shows the order only as far as the database is trusted, and an owner of the database can change it together with the draws. Hash-chaining of round state changes is not implemented.

It does detect edited, deleted, reordered or cut-off entries, a commitment or client seed changed after a fair draw, and, once the seed is revealed, a fair draw whose value was forged.

The control today is restricted access to the database ([operations](../runbooks/rng-operations.md), "What a database writer can and cannot do"). A keyed MAC per entry, with a key held outside the database, and the publication of round commitments and head hashes to an external append-only store are planned and **not implemented yet**.

## 8. Blackjack

This is what the game engine and the game `blackjack` 1.0.0 do with the protocol. It changes nothing above.

**A hand for one player** is a fair round with two draws, fixed before the client seed is asked for: `shuffle` with purpose `shoe` and `n` = 52 × decks, and `bytes` with purpose `shoe-salt` and `n` = 32. Both have `drawSeq` 0. The client seed is final before any card is dealt, and the server seed is told when the hand is over, so nobody can work out a card during the hand except the server.

**What a player checks**, on top of section 5:

1. The numbers of the shoe are cards: `n mod 52` counts ace to king of spades, then hearts, diamonds, clubs.
2. The shoe is dealt in rows of `seats + 1` cards, one for each seat and the last for the dealer; with one seat, places 0, 2, 4, … belong to the player and 1, 3, 5, … to the dealer. A split hand takes its cards from the same column, in the order of the player's decisions. So neither the time of a decision nor anybody else can change which card comes next.
3. The *commitment of the shoe*, shown with the first cards, is `SHA-256` over the compact JSON `{"order":[…],"protocol":"gp-shoe-v1","salt":"…"}`. It binds the server to the order before the first decision.

```python
# After the functions of section 5.
def shoe(seed, client_seed, round_id, decks):
    return shuffle(52 * decks, stream(seed, client_seed, round_id, "shoe", 0))

def salt(seed, client_seed, round_id):
    return stream(seed, client_seed, round_id, "shoe-salt", 0)(32).hex()

def commitment_of(order, salt_hex):
    text = json.dumps({"order": order, "protocol": "gp-shoe-v1", "salt": salt_hex}, separators=(',', ':'))
    return hashlib.sha256(text.encode()).hexdigest()

def card(n):
    return "A23456789TJQK"[n % 13] + "SHDC"[n % 52 // 13]

order = shoe(bytes(range(32)), "player-seed", "round_1", 1)
assert [card(n) for n in order[:12]] == "AC 5C 5H AS TH KD 4S 2S 6C 6D 2D 3D".split()
assert salt(bytes(range(32)), "player-seed", "round_1") == "8f45970da3fafcd75ade79a14360f2d1626d6e9087b64253525907afbe30b214"
assert commitment_of(order, salt(bytes(range(32)), "player-seed", "round_1")) == "b7117a51d6458d12ec1f8061a6b285b666126c12c7a4e0644a3d78006f48ab30"
```

**At a table with several seats** the draws are standard ones: no player has a seed in them, and nobody can check that the shoe was drawn at random. What can be checked:

- *A shoe for every round:* the cards do not exist while bets are taken. The commitment is shown with the first cards, and order and salt when the round has its result. This proves that the server did not change a card in answer to a decision, and not that the shoe was a fair one.
- *A shoe for several rounds:* the commitment is shown before betting opens in every round but the first, and the order when the shoe is finished. This proves the same for all its rounds. It does not prove that nobody at the operator knew the cards while bets were taken.

For the rest a player has to trust the operator, the log of section 7, and whoever audits both.

## 9. Baccarat

This is what the game engine and the game `baccarat` 1.0.0 do with the protocol. It changes nothing above.

**A round for one player** is a fair round with one draw, fixed before the client seed is asked for: `shuffle` with purpose `shoe`, `drawSeq` 0 and `n` = 52 × decks. Nobody decides anything in this game, so the two seeds alone decide the round. On top of section 5 a player checks:

1. The numbers of the shoe are cards, as in section 8.
2. The first card says how many are burned: its value, 10 for ten and pictures, 1 for an ace.
3. The next cards go to player, banker, player, banker, and then by the tableau.

```python
# After the functions of section 5, and shoe() and card() of section 8.
def points(c): return 0 if c[0] in "TJQK" else 1 if c[0] == "A" else int(c[0])
def total(cards): return sum(map(points, cards)) % 10

def baccarat_round(cards):
    """cards: the shoe from the card on with which the round begins. Gives player, banker, and how many cards were used."""
    player, banker, used, third = [cards[0], cards[2]], [cards[1], cards[3]], 4, None
    if max(total(player), total(banker)) < 8:
        if total(player) <= 5:
            third = points(cards[used]); player.append(cards[used]); used += 1
        against = {3: "012345679", 4: "234567", 5: "4567", 6: "67"}
        t = total(banker)
        if t <= (5 if third is None else 2) or (third is not None and str(third) in against.get(t, "")):
            banker.append(cards[used]); used += 1
    return player, banker, used

cards = [card(n) for n in shoe(bytes(range(32)), "player-seed", "round_1", 8)]
burned = points(cards[0]) or 10
assert (cards[0], burned) == ("4S", 4)
assert baccarat_round(cards[1 + burned:]) == (["2C", "3H", "4D"], ["7C", "7D", "7S"], 6)   # 9 to 1
```

**At a table with others** one shoe serves many rounds, and the draws are standard ones: no player has a seed in them. The shoe is shuffled in a round on which nobody can bet. From then on its *commitment*, as in section 8, is shown in every round before betting opens. When the cut card has been reached, order and salt are told. Then everybody can check that the commitment was the same all the time, that it fits the order, that the first round began behind the burned cards, and that each round began where the one before had ended.

This proves that no card was changed after the first bet on the shoe, and that no round was left out. It does not prove that the shoe was drawn at random, nor that nobody at the operator knew the cards while bets were taken. For that a player has to trust the operator, the log of section 7, and whoever audits both.
