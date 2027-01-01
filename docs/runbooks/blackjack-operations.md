# Blackjack: operations

Blackjack runs on the [game engine](rgs-operations.md); this page has only what is different. Design and failure analysis: `docs/superpowers/plans/2026-12-29-blackjack.md`. For players: [how a hand can be checked](../fairness/provably-fair-v1.md#8-blackjack). The rules offered here are common practice from general knowledge; no operator's or regulator's document was consulted, and nothing is certified. All values in the repository are placeholders.

## Setting up a table

```json
POST /v1/game-configs
{ "configKey": "blackjack-main", "version": 1, "gameId": "blackjack", "gameVersion": "1.0.0", "createdBy": "anna",
  "config": {
    "rtpBounds": { "minBps": 9000, "maxBps": 9975 },
    "currencies": { "USD": { "exposureCap": "100000000", "limits": { "default": { "min": "100", "max": "50000" } } } },
    "game": { "decks": 6, "seats": 5, "surrender": "late" } } }

POST /v1/tables
{ "tableId": "blackjack-1", "configKey": "blackjack-main", "mode": "live", "bettingWindowMs": 20000, "cadenceMs": 20000,
  "decisionMs": 20000, "resultPauseMs": 8000, "drawDeadlineMs": 60000, "actor": "anna" }
```

| Of the table | Meaning |
|---|---|
| `decisionMs` | How long a player may think, for each decision. Needed here, refused for roulette. So short that the longest hand anybody could play, 80 decisions, ends a day before the wallet returns its stakes: at most (`reservationTtlMs` − 1 day − `bettingWindowMs` − `drawDeadlineMs`) / 80 − 5 s, with the default of 7 days about 1 h 47 min. More is refused with `hand_outlives_stakes` and the maximum. If `reservationTtlMs` is lowered later, a table that no longer fits opens no rounds (`openRound`, `table_settings`) |
| `cadenceMs`, `resultPauseMs` | The next round opens when the later of both is over: `cadenceMs` from the opening of the last one, `resultPauseMs` from its result. While a hand is played no other round opens |
| `mode: "instant"` | A hand for one player on demand, provably fair. Needs `seats: 1` and `shuffle: "every-round"` |

`game` holds the rules. A new version applies to rounds opened after it; every round keeps its own.

| Field | Values, default first | Notes |
|---|---|---|
| `decks` | 6, 1, 2, 4, 8 | |
| `seats` | 7, 1 to 7 | Every round needs 26 rows of `seats + 1` cards: at most 1 seat with one deck, 3 with two |
| `maxSeatsPerPlayer` | 1 to 7 | |
| `shuffle` | `every-round`, `cut-card` | See [the shoe](#the-shoe) |
| `cutCard` | none | Cards before the cut card. Only with `cut-card`; 26 rows must be left, at 8 decks and 7 seats at most 209 (half) |
| `dealerHitsSoft17` | no, yes | |
| `blackjackPays` | `3:2`, `6:5`, `1:1` | |
| `dealerPeek` | yes, no | No: there is no hole card, the second card comes after the players |
| `lostToDealerBlackjack` | `original-only`, `all` | `all` only without peek. `original-only`: doubles and splits come back, those of bust hands too |
| `double` | `any`, `9-11`, `10-11` | On two cards; the last two on hard totals |
| `doubleAfterSplit` | yes, no | |
| `maxHands` | 4, 1 to 4 | 1: no splitting. Cards of equal value can be split |
| `resplitAces`, `hitSplitAces` | no, yes | A split ace gets one card otherwise. The first needs `maxHands` 3 or 4 |
| `surrender` | `none`, `late` | Late only with peek |
| `insurance` | yes, no | Half the stake, 2:1. On a blackjack it is what players call even money |
| `fiveCardCharlie` | no, yes | |

- **Stakes** are multiples of 2, or of 5 or 10 with 6:5, so that nothing is ever rounded. Others are refused (`stake must be a multiple of`).
- **Insurance is half a stake.** The rules service checks it like every bet: if its `betMin` is above half of the table's minimum, insurance is refused for small stakes.
- **The limits of the table hold for the first stake.** Doubles and splits are equal to it. Limits of the player and of the rules service hold for each stake.
- **The exposure cap** counts for each seat everything that may follow: `2 × maxHands × 2` times the stake with double after split. For five seats at 500.00 with four hands that is 40 000.00.

## RTP

The engine works the RTP of the rules out when a configuration is created, and refuses it outside the bounds. That takes one to two seconds for each set of rules, once per process, during which this instance answers nobody: create configurations when little is going on.

| Six decks, dealer stands on soft 17, double after split, four hands | Player's return per first stake |
|---|---|
| 3:2 | 99.597 % |
| with late surrender | 99.670 % |
| dealer hits soft 17 | 99.385 % |
| no hole card, `all` | 99.486 % |
| 6:5 | 98.237 % |
| 1:1 | 97.331 % |
| a player who never decides, 3:2 | 84.0 % |

- **Assumption:** the best player who does not count cards and does not look at other hands. For that strategy the number is exact. Most players get less; somebody who counts can get more, with `cut-card` even more than 100 %.
- **The bounds that come with the software, 85 to 99 %, refuse every one of the 3:2 rules.** Set the ceiling of your licence with `POST /v1/platform/rtp-bounds` and `loosen: true`. One deck with 3:2 returns about 100 % and is refused by any ceiling below that.
- **Insurance** is an entry of its own: at most 93.2 % with six decks, for a player without a ten.
- **Running totals** (`/v1/rtp`) count every stake, also doubles and splits: with the first set of rules, players stake 1.13 times the first stake on average, so that `paid / wagered` tends to 1 − 0.00403 / 1.1317 = 99.644 % for the best player. Deviations are larger than for even chances: after 100 000 hands still about 0.7 percentage points in one of twenty cases.
- With a cut card the return differs by some hundredths of a percent from these numbers, because the number of rounds depends on the cards.

## The life of a round

| State | What is true | What happens next |
|---|---|---|
| `OPEN` | One stake per seat. A shoe that is already in use has its commitment in the round | Locked at `closesAt`, or by `play` |
| `LOCKED` | No bet any more | `DEALING`; `VOIDED` with `no_bets` if nobody has bet: nothing is drawn |
| `DEALING` | As `DRAWING` in roulette: a new shoe is drawn. If that fails until the deadline, all stakes go back | `PLAYING`, or `DEALER` if nobody has anything to decide |
| `PLAYING` | The cards are out. Every seat has its own clock. **From here on nobody can call the round off** | `DEALER` with the last decision |
| `DEALER` | Nobody can decide any more. Dealer and results follow from the shoe | At once `RESOLVED` |
| `RESOLVED` and on | As for every game | |

**Decisions.** `POST /v1/rounds/:id/actions` with `seat`, `turn`, `action`, `actionId`. `turn` is the number of actions of the seat that the client has seen. All refusals leave the hand as it was:

| Reason | Meaning |
|---|---|
| `stale_turn` | The hand has changed since: load it again |
| `illegal_action` | Not possible with this hand; `legal` says what is |
| `decision_time_over` | Too late. The automatic decision counts |
| `superseded` | The player has chosen something else while the stake for this was being taken |
| `hand_over`, `nothing_to_decide` | The round or the seat is finished |
| `too_many_attempts` | More than 20 stakes were asked for at one seat |
| any rule, `INSUFFICIENT_FUNDS` | Wallet or rules have refused the stake. Final for this `actionId` |

After a 503 the same request may be sent again with the same `actionId`; it asks the wallet and the rules anew. Or the player does something else: then a stake of which nobody knows whether it was taken is returned after the hand.

**Time.** An action counts before the end of its time by the clock of the database. A stake that was asked for in time may be accepted up to 5 s after the request (`stakeWaitMs`, pinned in the round). When time is over the engine stands, or declines insurance, and then stands on all other hands of that seat. The log marks this as `automatic`.

## The shoe

A shoe is one shuffle of all cards and a salt of 32 bytes, drawn by the RNG service after betting has ended and held back until then, like every draw. It is dealt in rows, one card for each seat and one for the dealer, whether a seat is taken or not. So the cards of a seat depend on the shoe and its own decisions, and on nothing else.

| | `every-round` | `cut-card` |
|---|---|---|
| Cards exist while bets are taken | never | in every round but the first of a shoe |
| Commitment is shown | with the first cards | before betting opens, in the first round with the first cards |
| Order is told | with the result | when the shoe is finished |
| Counting cards | useless | possible |

**`every-round` is the default for a reason.** With `cut-card`, whoever can read `round_draws` in the database of the engine, or `draw_log` in that of the RNG service, knows the cards of the next round while bets are taken. Before you use it: who has read access to both, to their backups and replicas? Is every access on record? The identity `operator` can read the draws of a round from the RNG service (`GET /v1/rounds/:id/draws`), also those of a shoe in use: with `cut-card`, take that route off its list in `packages/service-kit/src/access.ts` or give the key to nobody who can play. In both modes such a person knows the hole card while a hand is played.

A shoe ends when a round has ended at or behind the cut card, or when a new version of the configuration, or another configuration for the table, takes effect. Nothing else ends one, on purpose: dropping a shoe is choosing between shoes.

**Closing a `cut-card` table for good.** Closing alone does not end the shoe, because the table can be opened again and must then go on with it: otherwise closing and opening would be a way to choose between shoes. As long as that is open the order is told to nobody, and players and auditors cannot check the last rounds. So let the rules end the shoe first:

1. `PATCH /v1/tables/:id` with the `configKey` of a configuration with `shuffle: "every-round"`.
2. Wait until the table has opened its next round. With that the order of the old shoe is told (`shoe_finished`). The new round has a shoe of its own, which is told with its result; without bets none is drawn.
3. `PATCH /v1/tables/:id` with `"status": "closed"`.

A table that was closed without this: open it with that configuration, and go on with step 2. This finds them:

```sql
select t.table_id, s.round_id as shoe from tables t join rounds s using (table_id) where t.status = 'closed' and s.shoe_round_id = s.round_id and s.shoe_commitment is not null and s.shoe_finished_at is null;
```

Rounds that go on with a shoe cannot be voided by an operator, for their cards exist. To stop a table, close it: the running round is played to its end.

A column can run out only in theory: 26 cards for one seat. Then the hand stands. No hand has come near it in 3.6 million simulated ones, in which fewer than 17 rows left would have ended the test.

## Alerts and incidents

| Signal | Meaning | Action |
|---|---|---|
| `tick`, `deal` or `resolve` | A dealt round cannot go on in this build. It is tried again for ever and never voided | `causeMessage` says why. Mostly a build without the game version, or records that were edited: verify the round |
| `deal` with `shoe_damaged` | The order of the shoe is not the one that was committed to | Somebody has changed `round_draws`. At once: [A damaged shoe](baccarat-operations.md#a-damaged-shoe), which holds for rounds on a `cut-card` shoe too |
| `actAdvance`, `playAdvance` | The result took longer than a player waits | Workers finish the round |
| `status().unfinishedRounds.PLAYING` grows | Time is not running out for players who are gone | Are the workers running? `/ready`, `dueLagMs` |

**Stuck hands.** There are none by design: when nobody decides, the engine does, and it needs only its own database for it. A round that stays `PLAYING` longer than `decisionMs` times the number of decisions left has no worker, or a worker that fails (above).

```sql
select round_id, table_id, state, dealt_at, due_at, attempts, actions_count from rounds where state in ('DEALING', 'PLAYING', 'DEALER') order by opened_at;
select seq, seat, turn, action, automatic, bet_id, at from round_actions where round_id = '...' order by seq;
select bet_id, bet_type, seat, amount, state, last_error from bets where round_id = '...' order by seq;
```

**Wallet or rules away during a hand.** Hit, stand and surrender go on. Double, split and insurance are answered with a 503 and can be repeated. When the time is over the hand stands. Payments are made when the wallet is back, and stakes without an answer are returned.

**RNG service away.** Hands in play are not affected, nor are rounds that go on with a shoe. Rounds that need a new shoe wait and are voided at the deadline. No round can be opened, for each is put on hold there first.

**A player complains about a card.** `GET /v1/audit/rounds/:id`, when the shoe is finished: `actions` with times, `draws` with the whole shoe. Take the column of the seat (place `start + row × (seats + 1) + seat`) and compare. While a shoe is in use the answer has `shoeWithheld: true` and no order, for auditors too.

## Verification

`verifyRound` plays the round again from the shoe, the pinned rules and the log. In addition to [what it checks for every round](rgs-operations.md#verification):

| Problem | Meaning |
|---|---|
| `actions` | The log is broken, or has an action that was not legal, came after its time, led to another state than recorded, or was decided for a player who still had time |
| `shoe` | The order does not fit the commitment; the round did not begin where the one before had ended; a shoe was dropped before its cut card, or told while it was in use |

**Not covered:** payouts are worked out again by the same code that paid. That this code is right is what its tests are for: they compare it with a second calculation.

### What somebody with write access to the database can do

| Change | Found by |
|---|---|
| Any field of `round_actions`, a missing or added action | Hash chain, its end in the round and in the event `played`, and the rules themselves |
| `round_draws` of a shoe | Commitment, draw log, event `drawn` |
| `shoe_*`, `decision_ms`, `stake_wait_ms`, `dealt_at`, `played_at` | Event chain of the round |
| A round with bets on a `cut-card` shoe that is voided, also if its history and the refunds fit | Refused by a trigger, and found as `voided_with_cards`. Rounds on which nobody has bet are voided by rule (`no_bets`) |
| `parent_bet_id`, `seat`, `exposure` and the rest of a stake | Event chain, ledger |
| `decision_ms`, `result_pause_ms` of a table | Not found if it is done in the database: later rounds are pinned to the new value. `operator_actions` has only changes made through the API |

Triggers refuse all of this first, unless they are switched off by the owner of the tables. **Not found:** a rewrite of all chains of a round that is also consistent with the draw log and the ledger; and *reading*: somebody who knows the shoe and plays well leaves no trace but the winnings. Look at the results of players at `cut-card` tables.

## Tests

| What | How |
|---|---|
| Rules, RTP, engine, crashes, concurrency | `npm test` |
| 3.6 million hands with the real generator, 9 minutes | `npm run test:slow -- services/rgs` |
| In a browser | `npm run test:e2e` |
| Kafka and `SIGKILL` | `npm run test:kafka` |

**A shoe that is known beforehand** exists for tests: the game `blackjack-scripted`. It needs `ALLOW_TEST_GAMES=true` for the engine, which refuses to start with it unless `NODE_ENV` is `test` or `development`, and the registry of games refuses it by itself too.
