# Baccarat: operations

Punto Banco on the [game engine](rgs-operations.md); this page has only what is different. Design and failure analysis: `docs/superpowers/plans/2027-01-01-baccarat.md`. For players: [how a round can be checked](../fairness/provably-fair-v1.md#9-baccarat). The tableau and the usual payouts are common knowledge; no operator's or regulator's document was consulted, and nothing is certified. All values in the repository are placeholders.

## Setting up a table

```json
POST /v1/game-configs
{ "configKey": "baccarat-main", "version": 1, "gameId": "baccarat", "gameVersion": "1.0.0", "createdBy": "anna",
  "config": {
    "rtpBounds": { "minBps": 8500, "maxBps": 9900 },
    "currencies": { "USD": { "exposureCap": "100000000", "limits": {
      "player": { "min": "100", "max": "100000" }, "banker": { "min": "100", "max": "100000" },
      "tie": { "min": "100", "max": "10000" }, "player_pair": { "min": "100", "max": "5000" }, "banker_pair": { "min": "100", "max": "5000" } } } },
    "game": { "decks": 8, "cutCard": 402 } } }

POST /v1/tables
{ "tableId": "baccarat-1", "configKey": "baccarat-main", "mode": "live", "bettingWindowMs": 20000, "cadenceMs": 30000,
  "resultPauseMs": 10000, "drawDeadlineMs": 60000, "actor": "anna" }
```

| Field of `game` | Values, default first | Notes |
|---|---|---|
| `decks` | 8, 6 | |
| `cutCard` | none, 12 to `52 × decks − 5` | Cards before the cut card, the burned ones included. **A live table needs one; a table for single players (`mode: "instant"`) must have none.** The other way round is refused with `wrong_kind_of_shoe`. Usual: 14 cards from the end, 402 of 416 or 298 of 312 |
| `banker` | `{ "rule": "commission", "commissionBps": 500 }`, `{ "rule": "no-commission" }` | Without commission the banker pays 1:1, but 1:2 when he wins with six |
| `rounding` | `refuse`, `down` | See [commission](#commission-and-rounding) |
| `tiePays`, `pairPays` | 8, 11 | To 1. `pairPays` is for player pair and banker pair |
| `eitherPairPays` | none | 5 to 1 is usual. Without a value the bet does not exist |
| `dragonBonus` | none | `{ "natural": 1, "by": [1, 2, 4, 6, 10, 30] }`: for a win with a natural, and by 4, 5, 6, 7, 8, 9 points. A tie of naturals pushes |

- **What a table offers** is what the game configuration has *and* the currency has limits for, by name or through `default`. `max` holds for all stakes of a player on one place in a round.
- **Times.** The page takes up to 4 s to show a round. Leave at least 8 s between the end of betting and the next round. `resultPauseMs` is also the time for which a shuffle is shown.
- **Player and banker in one round** may be bet on by the same player, as at a real table. That costs the commission and can serve to meet wagering conditions: whoever adds bonuses has to exclude it there.
- `GET /v1/tables/:id/rules` shows everybody rules, limits and returns. The exposure cap is not in it. A round is played and paid by the version that it was opened with, so the answer is for the round that is going on at a live table, and between rounds for the next one. With `?roundId=` it is for that round, at a table for single players only if it is the player's own. `configKey` and `configVersion` say which version it is, and the announcement of every round has them too: the page loads the rules again when they change, and takes no bet before it has them.
- `GET /v1/tables/:id/results` is for the scoreboard: the public results of the shoe in use, oldest first. Only live tables have it.

## Returns

The engine works them out when a configuration is created, exactly, from all ways in which six cards can come from the shoe. **Floor and ceiling of the platform hold for each bet by itself**, because a player can play one bet only. One bet outside them refuses the whole configuration, also if no currency has limits for it. Side bets need a low floor, and that one then holds for all games: [what to do about it](rgs-operations.md#rtp-bounds-of-the-platform).

| Return to players | 8 decks | 6 decks |
|---|---|---|
| Player | 98.7649 % | 98.7626 % |
| Banker, 5 % commission | 98.9421 % | 98.9442 % |
| Banker, 4 % commission | 99.4007 % | 99.4028 % |
| Banker without commission | 98.5419 % | 98.5452 % |
| Tie, 8 to 1 | 85.6404 % | 85.5618 % |
| Tie, 9 to 1 | 95.1560 % | |
| Player pair, banker pair, 11 to 1 | 89.6386 % | 88.7460 % |
| Either pair, 5 to 1 | 86.2901 % | 85.4635 % |
| Dragon bonus on the player | 97.3483 % | 97.3325 % |
| Dragon bonus on the banker | 90.6269 % | 90.6111 % |

- A stake that comes back on a tie counts as staked and returned.
- The numbers hold for the first round of a shoe, and on average over all shoes for every later one. Burned cards change nothing.
- With a cut card the number of rounds depends on the cards, which could shift the returns a little. In a separate simulation of 963 million rounds, 8 decks with the cut card at 402, no shift was seen: player 98.764 % ± 0.003, banker 98.943 % ± 0.003, dragon bonus on the player 97.335 % ± 0.008.
- In the last rounds of a single shoe the odds differ, since cards are missing. On player and banker that is worth almost nothing to somebody who counts. Side bets move more. So: low limits for side bets, and a cut card that is not too far back.
- The running totals (`/v1/rtp`) are for all bets of a table together. Compare them with the returns above only by weighting those with the stakes on each bet.

## Commission and rounding

Commission is kept from the win when it is paid. Nobody ever owes any.

- `rounding: "refuse"`: a stake on which a payout could have a fraction is refused (`a stake on the banker must be a multiple of 20`). With 5 % that is 20 minor units, with 4 % 25, with 2.5 % 40, without commission 2. All other bets take every amount. Choose chips that fit.
- `rounding: "down"`: the payout is rounded down to a whole minor unit. The return of a stake on the banker is then lower than in the table, by less than 46 % divided by the stake in minor units:

| Stake, minor units | Return on the banker is lower by less than |
|---|---|
| 20 | 2.3 percentage points |
| 100 | 0.46 |
| 1 000 | 0.046 |

**No stake that the limits allow may return less than the floor.** The engine works out, for each currency, which stake between `min` and `max` returns least on the banker, and refuses the configuration if that is below `rtpBounds` or the floor of the platform. The worst stake is seldom the smallest: 20 is paid exactly, 21 is not. With 5 % and eight decks:

| `min` for `banker` | Worst stake | It returns |
|---|---|---|
| 1 | 1 | 55.38 % |
| 3 | 3 | 85.95 % |
| 20 | 21 | 96.87 % |
| 100 | 101 | 98.51 % |
| 1 000 | 1 001 | 98.90 % |

The stake and its return are in the report (`lowest`), also when the configuration is refused: raise `min`. A floor that is raised later stops a table in the same way as for every other return. There is no rounding up: on a stake of less than 20 units it would pay without commission, which returns 101.2 %.

## The shoe

1. **The shuffle round.** A table without a shoe opens a round on which nobody can bet. It is closed from the beginning (`bettingMsLeft: 0`, `shoe.preparing: true`; a bet is refused with `betting_closed`). Like in every round the RNG service holds the draw back until the engine releases it, and logs it: one shuffle of all cards and a salt of 32 bytes.
2. **Burning.** The first card is turned over. As many cards as it is worth are laid aside unseen, 10 for ten and pictures, 1 for an ace. Card and number are in the result.
3. **The commitment**, SHA-256 over salt and order, is in the result of the shuffle round.
4. **Rounds.** Each goes on where the one before has ended: player, banker, player, banker, then the third cards. The commitment is in the announcement (`rgs.round.opened` version 3) and in the round *before the first bet*. Rounds without bets are dealt too.
5. **The cut card.** The round that reaches it is the last one of the shoe. With its result the order and the salt are told (`shoe.finished: true`, `draws` in every round of the shoe), and the next round is a shuffle round.

A new version of the configuration, or another configuration for the table, ends a shoe too, before its next round. Nothing else does, on purpose: dropping a shoe is choosing between shoes.

**While bets are taken at a live table, the cards exist.** Whoever can read `round_draws` in the database of the engine, or `draw_log` in that of the RNG service, knows them. That is the price of one shoe for many rounds, and it is so in every live round of this game. Before you open a live table:

- Who has read access to both databases, their backups and replicas? Is every access on record? None of them may play, here or through others.
- The identity `operator` can read the draws of any round from the RNG service (`GET /v1/rounds/:id/draws`), a shoe in use included. Take that route off its list in `packages/service-kit/src/access.ts`, or give the key to nobody who can play.
- Look at the results of players who bet only now and then, and high. Somebody who knows the cards leaves no other trace.

At the table for single players no card exists before the player has given the seed.

**Closing a table for good.** Closing does not end the shoe: the table can be opened again and then goes on with it. To have its order told:

1. `PATCH /v1/tables/:id` with the `configKey` of another configuration of baccarat with a cut card (or create a new version of the present one).
2. Wait until the shuffle round has opened. With that the old shoe is told.
3. At once `PATCH /v1/tables/:id` with `"status": "closed"`. If a round with bets has been opened meanwhile, begin again.

This finds tables that were closed while players had bet on a shoe that nobody was told:

```sql
select t.table_id, s.round_id as shoe from tables t join rounds s using (table_id) where t.status = 'closed' and s.shoe_round_id = s.round_id and s.shoe_commitment is not null and s.shoe_finished_at is null
  and exists (select 1 from rounds r join bets b using (round_id) where r.shoe_round_id = s.round_id);
```

## The life of a round

As in the [table for every game](rgs-operations.md#the-life-of-a-round), with two differences for live tables:

| State | Shuffle round | Round with bets |
|---|---|---|
| `OPEN` | For an instant. Nobody can bet | Bets until `closesAt`. The shoe is fixed |
| `DRAWING` | The shoe is drawn. If that fails until the deadline: `VOIDED`, and the next shuffle round follows | The cards come from the stored shoe. The RNG service is not asked |
| `VOIDED` | By the deadline, or by an operator before the draw | **Never**, for its cards exist, and nobody may decide whether it counts. The one exception is a shoe that was changed in the database and cannot be dealt: [A damaged shoe](#a-damaged-shoe) |

So an operator cannot call off a round on which somebody can bet. To stop a table, close it: the running round is played and paid.

## Alerts and incidents

| Signal | Meaning | Action |
|---|---|---|
| `resolve` with "not the one that was committed to" | Somebody has changed `round_draws`. Nothing is dealt and nothing paid from such a shoe; the round stays `DRAWING` | At once: [A damaged shoe](#a-damaged-shoe) |
| `resolve` otherwise | This build cannot evaluate the round, mostly because the version of the game is missing | Deploy one that can. The round is tried again for ever |
| `openRound` with `table_settings` | The newest configuration has no cut card at a live table, or has one at a table for single players | Create a version that fits |
| `openRound` with `platform_rtp_bounds` | The bounds were changed, and a bet is outside | Tie and pairs are the lowest: see [returns](#returns) |
| `draw`, `tablePaused` | No shoe can be shuffled. Nobody has bet on these rounds, no stake is concerned | RNG runbook |

```sql
-- Where the tables are in their shoes
select r.table_id, r.round_id, r.state, r.shoe_round_id = r.round_id as shuffle, r.shoe_start, r.shoe_end, r.due_at, r.attempts
from rounds r where r.game_id = 'baccarat' and r.finished_at is null order by r.opened_at;
-- All rounds of one shoe
select sequence, round_id, state, shoe_start, shoe_end, outcome->'results'->>'winner' as winner, bets_count from rounds where shoe_round_id = '...' order by sequence;
```

### A damaged shoe

The stored shoe of a round is not the one that was committed to. Somebody has changed the database. The engine deals nothing from it, so the round would stay `DRAWING` (in blackjack `DEALING`) for ever, its stakes reserved until the reservation expires, and the table would open no other round. Two people end that:

1. **Keep the evidence.** Save the database of the engine and the draws of the shoe from the log of the RNG service (`GET /v1/rounds/<shoeRoundId>/draws`), which still has the right order. What follows changes neither.
2. **The first person reports it:** `POST /v1/rounds/<roundId>/damaged-shoe` with `{ "actor": "anna", "reason": "incident 7" }`. The engine looks at the shoe itself and refuses with `shoe_intact` when it fits the commitment: then the round can be dealt, and something else is wrong. The report **closes the table** and moves no money. It answers with the round that drew the shoe.
3. **Somebody else confirms it:** `POST /v1/rounds/<roundId>/damaged-shoe/confirm` with their own `actor` and a `reason`. The same name is refused (`second_person`), by the engine and by a trigger. The shoe is looked at once more. Then the round is `VOIDED` with `shoe_damaged`, every stake goes back at once in the normal way (the workers finish what the wallet delays), and the shoe is ended.
4. **Verify all rounds of the shoe**, work out from the log of the RNG service what the round would have paid, and look at who had bet on it. If the rules of the licence say that the right result counts, pay the difference by the operator's own procedure.
5. **Find out who changed the database before anybody plays again.** Then open the table, `PATCH /v1/tables/:id` with `"status": "open"`. It begins with a new shoe.

- Both calls can be repeated. They need the identity `operator`. **The engine believes the names it is told**, as in every call of an operator: that two people stand behind them is for your procedure to make sure, each with their own access to the key.
- Everything is in `operator_actions`: `damaged_shoe_reported` and `damaged_shoe_confirmed` for the round, `table_updated` for the table.
- The round is reported as `voided_with_cards` by every verification from then on, on purpose. Somebody who changes a shoe so that a round has to be called off gets the same as somebody who voids it. The rounds before it on the same shoe are reported too, for their cards cannot be checked any more in this database.
- When the shoe is ended its order is told like that of every shoe. What is told is the changed order: it does not fit the commitment, and players who check will see that. Tell them.
- If the right order is put back before step 3, the round is dealt and paid as if nothing had happened, and the confirmation is refused.

**RNG service away.** The round in hand is finished from the stored shoe. But none can be opened, for each is first put on hold there. **Wallet or rules away.** No bet is taken; results come out all the same, and wins are paid when the wallet is back.

**A player complains about a round.** `GET /v1/audit/rounds/:id` of the back office shows bets, payouts, ledger entries and the check. The cards can be compared with the order of the shoe when the shoe is finished; before, the answer says `shoeWithheld: true`, for auditors too.

## Verification

`verifyRound` deals the round again and works out every payout. In addition to [what it checks for every round](rgs-operations.md#verification), `shoe` means: the order does not fit the commitment; the round did not begin where the one before had ended, or used another number of cards; the shoe was dropped before its cut card, or told while it was in use; or there is a bet on a shuffle round.

**Not covered:** payouts are worked out again by the code that paid. That it is right is shown by its tests, which compare it with a second implementation.

### What somebody with write access to the database can do

| Change | Found by |
|---|---|
| The order or the salt of a shoe, before or after its rounds | Before: the round is not dealt. After: commitment, draw log, event `drawn`. Also if the commitment and all hash chains in the engine are rewritten, by the draw log of the RNG service |
| Beginning or end of a round in the shoe, `shoe_finished_at`, commitment | Event chain of the round, the neighbouring rounds, the cards themselves |
| A bet, its stake or its payout | Event chain, ledger, and the payout worked out again |
| The commission, or another payout, in a stored configuration | Its hash, which each round knows |
| A bet on a shuffle round | Refused by a trigger, and found as `shoe` |
| A round on a shoe that is voided, with a bet on it or without, also if its history and the refunds fit | Refused by a trigger, and found as `voided_with_cards` |
| A configuration or the times of a table | Not found if it is done in the database. `operator_actions` has only changes made through the API |

Triggers refuse nearly all of this first, unless the owner of the tables switches them off. **Not found:** a rewrite that is consistent in the databases of the engine, the RNG service and the ledger, although players and the broker's log have the commitments that were published before; and *reading*, see above.

## Upgrading

The gateway first, for it must know version 3 of `rgs.round.opened` and the reason `shoe_damaged`, then the engine, then the website: it shows no odds of a round whose rules an older engine does not tell. Create tables of baccarat after that. Migration `007_shared_shoes.sql` changes only constraints and adds one trigger; rounds of other games are not touched. `008_damaged_shoes.sql` changes one constraint and one trigger and adds an index.

## Tests

| What | How |
|---|---|
| Tableau, payouts, odds, engine, verifier, crashes, concurrency, 300 000 rounds | `npm test` |
| 8 million rounds with the real generator, and 2 × 50 000 shoes, half an hour | `npm run test:slow -- services/rgs/test/baccarat` |
| In a browser | `npm run test:e2e` |
| Kafka and `SIGKILL` | `npm run test:kafka` |

For tests there is `baccarat-scripted`, with known cards on top of the shoe. It needs `ALLOW_TEST_GAMES=true`, which the engine refuses unless `NODE_ENV` is `test` or `development`.
