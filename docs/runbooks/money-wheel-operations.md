# Money wheel: operations

A game show on the [game engine](rgs-operations.md): one wheel for everybody, a slot above it, four bonus rounds. This page has only what is different. Design and failure analysis: `docs/superpowers/plans/2027-01-02-money-wheel.md`. No operator's or regulator's document was consulted, and nothing is certified. All values in the repository are placeholders.

## Before production: name, artwork, licence

**The owner has to decide this, and it has not been decided.**

- The demo table is called `Crazy Time (demo)`. That is the working title of the owner **and the name of a product of somebody else**. It may not go public without a licence. It is one constant, `WHEEL_TITLE` in `apps/web/src/player/wheelModel.ts`; engine, events and configurations say `money-wheel`.
- Drawings, texts, names of two bonuses (Target Hunt, Grand Wheel), layout and all tables of multipliers were made for this repository. Whether a game with these mechanics may be offered under another name (trademark, design, copyright, patents) is for a lawyer to say, in each country.

## A round

| State | What happens | What everybody can see |
|---|---|---|
| `OPEN` | Bets until `closesAt` | The plan of the first draws. Nothing is drawn |
| `LOCKED`, `DRAWING` | Top slot, its multiplier, and the wheel are drawn, in this order | Nothing |
| `BONUS` | Only if the wheel has stopped at a bonus. The table waits `show.spinMs`, until the wheel has stopped on the screens, and then the bonus is drawn | `bonus`: top slot and wheel, and from when on the bonus can be drawn. **The result of the bonus does not exist yet** |
| `RESOLVED`, `SETTLING`, `SETTLED` | Results and payouts are fixed, and paid at once | Everything |

- **The top slot is drawn after the last bet**, never before: known earlier, it would say what to bet on. The page shows it before the wheel stops.
- The website shows the result later than the server tells it, for the wheel has to turn first. Whoever reads the API knows it some seconds earlier. Nobody can bet any more then.
- **Nothing that a player chooses in a bonus counts.** Pointing at a target stays in the browser. One result is for all.
- The next round opens when the result has been shown (`show`), then `resultPauseMs` has passed, and `cadenceMs` since the last opening.

## Setting up a table

```json
POST /v1/game-configs
{ "configKey": "wheel-main", "version": 1, "gameId": "money-wheel", "gameVersion": "1.0.0", "createdBy": "anna",
  "config": {
    "rtpBounds": { "minBps": 9400, "maxBps": 9700 },
    "currencies": { "USD": { "exposureCap": "1000000000", "maxWin": "50000000", "limits": {
      "default": { "min": "10", "max": "10000" }, "number_1": { "min": "10", "max": "100000" } } } },
    "game": { "wheel": ["grand_wheel", "number_2", "…"], "topSlot": { "…": 0 }, "coinFlip": {}, "targetHunt": {}, "pachinko": {}, "grandWheel": {}, "maxMultiplier": 20000, "show": {} } } }

POST /v1/tables
{ "tableId": "wheel-1", "configKey": "wheel-main", "mode": "live", "bettingWindowMs": 15000, "cadenceMs": 15000, "resultPauseMs": 5000, "drawDeadlineMs": 60000, "actor": "anna" }
```

`packages/game-money-wheel/src/example.ts` has a complete `game` to begin with.

| Field of `game` | Values | Notes |
|---|---|---|
| `wheel` | 8 to 120 kinds, in their order on the wheel | Each segment is as likely as any other. Every kind needs one |
| `topSlot` | `null`, or weights for each kind and for `none`, and `multipliers` with weights | |
| `coinFlip.multipliers` | values with weights | One for each side, independent |
| `targetHunt.multipliers` | values with the number of cells | 2 to 200 cells together |
| `pachinko` | `slots`: values and `"double"`; `maxDrops` 1 to 10 | The last possible drop lands only in a slot that pays |
| `grandWheel` | `segments`: values, `"double"`, `"triple"`; `maxSpins` 1 to 10 | The same |
| `maxMultiplier` | 10 to 1 000 000 | No bet pays more to one, whatever was doubled and multiplied |
| `show` | `spinMs`, `bonusMs` for each bonus, `repeatMs` for each further drop or spin; each at most 120 s | The website hurries if these are short. Below 9 s for the wheel and 12 s for a bonus it looks rushed |

- Bets are `number_1`, `number_2`, `number_5`, `number_10`, `coin_flip`, `target_hunt`, `pachinko`, `grand_wheel`: `selection: { "type": "pachinko" }` and nothing else.
- **Only live tables.** `mode: "instant"` is refused with `live_only`.
- **Times and stakes.** Betting window, twice the draw deadline, `spinMs` and a day for paying have to fit into `reservationTtlMs`. Otherwise the table is refused, and opens no round (`round_outlives_stakes`).

## How much one round can cost

Payout: `stake × (N + 1)`, where `N` is the number or the multiplier of the bonus, times the top slot if it has hit. Everything is a whole number; nothing is rounded.

| Limit | What it does |
|---|---|
| `maxWin`, per currency | **The most that one player gets from a round, stakes included.** If the bets of a player would get more together, they are paid in the order in which they were placed until it is used up. Payouts are cut to the unit. What a bet would have got is kept (`fullPayout` in every answer about the bet), the page and the history of the player show both, and the verifier works out both. The limit is in `GET /v1/tables/:id/rules` and on the page before anybody bets |
| `exposureCap`, per currency | **The most that one round can cost the table.** A bet whose worst case does not fit is refused before its stake is taken (`exposure_limit`). A win is never cut because others have won too |

- Worst case of a bet: `min(stake × (most + 1), maxWin)`. In the example `most` is 50, 100, 250, 500 for the numbers, 5 000 for Coin Flip, 12 500 for Target Hunt, 20 000 for the others. Bets on different kinds are added up although one can win: on the safe side.
- **Plan the cap from `maxWin`.** With 500 000.00 and 10 000 000.00, twenty players with the highest stake on Grand Wheel fill a round, or 500 with 1.00. If `exposure_limit` turns up in the logs of busy tables, raise the cap or lower `maxWin` or the limits.
- `maxWin` must not be above `exposureCap` and has to be at least twice the highest stake. Without it there is no such limit, and the worst case is the one above.
- Who pays a win of 20 000 to 1, and from which account, is a question for before the first round.

## Returns

Worked out exactly when a configuration is created, each kind by itself. The example:

| Bet | Comes, of 54 | Return | The most, to one | One bet in so many gets that |
|---|---|---|---|---|
| 1 | 21 | 96.024 % | 50 | 4 286 |
| 2 | 13 | 95.943 % | 100 | 6 593 |
| 5 | 7 | 96.024 % | 250 | 21 429 |
| 10 | 4 | 95.963 % | 500 | 54 000 |
| Coin Flip | 4 | 95.198 % | 5 000 | 4.3 million |
| Target Hunt | 2 | 95.398 % | 12 500 | 3.7 million |
| Pachinko | 2 | 95.521 % | 20 000 | 184 million |
| Grand Wheel | 1 | 94.869 % | 20 000 | 35 million |

**`maxWin` lowers the return of high stakes**, because the rarest wins are cut. What counts is how many times the highest stake it is:

| `maxWin` / highest stake | 10 | Coin Flip | Target Hunt | Pachinko | Grand Wheel |
|---|---|---|---|---|---|
| 300 | 95.59 % | 92.79 % | 88.19 % | 90.60 % | 86.00 % |
| 1 000 | 95.96 % | 94.75 % | 92.66 % | 94.35 % | 92.13 % |
| 5 000 (example) | 95.96 % | 95.20 % | 95.13 % | 95.46 % | 94.60 % |

The engine checks the return **at the highest stake** against `rtpBounds` and the floor of the platform, and refuses the configuration if it is too low; the report has it as `lowest`. The page shows it in a column of its own. A player who splits a stake over several bets on one kind is in the same place: limit and `maxWin` hold for the sum.

The running totals (`/v1/rtp`) move slowly here: bonuses are rare and high. After 2 million rounds the measured return of a single kind still differs by more than 2 percentage points for Grand Wheel in one of twenty cases.

## Alerts and incidents

| Signal | Meaning | Action |
|---|---|---|
| `drawBonus` | The draws of a bonus failed. Tried again, at most every 10 s, for ever | As for `draw`: [RNG runbook](rng-operations.md) |
| `bonusOverdue`, `status().overdueBonuses > 0` | A bonus could not be drawn for `drawDeadlineMs`. Stakes stay reserved, the table waits. The round is never voided by itself, for the result of the wheel is public and some have won by it | Bring the RNG service back: the round goes on by itself. If it does not come back: [below](#a-round-that-cannot-be-finished) |
| `resolve` with "not those that the history of the round has" | **Somebody has changed the draws of a running round in the database.** Nothing more is drawn or paid | At once: [below](#a-round-that-cannot-be-finished) |
| `resolve` otherwise | This build cannot evaluate the round, or the configuration is damaged | Deploy a build that has the game |
| `openRound` with `table_settings` | `round_outlives_stakes` or `live_only` after a new configuration | Change the times |

```sql
select round_id, table_id, state, stage->'results'->'wheel'->>'segment' as bonus, stage_due_at, attempts, due_at from rounds where state = 'BONUS' order by stage_due_at;
```

### A round that cannot be finished

The wheel was drawn, and the bonus cannot be: the RNG service is gone for good, or stored draws or the configuration are damaged. **Act before `reservationTtlMs` is over** (7 days by default): then the wallet returns the stakes by itself. Two people end the round:

1. **Keep the evidence**: the database of the engine, and the log of the RNG service for the round, if it answers.
2. **The first person reports it:** `POST /v1/rounds/<roundId>/stuck` with `{ "actor": "anna", "reason": "incident 9" }`. The engine first tries to finish the round itself. If that works, the call is refused (`not_stuck`) and the round is paid. It is also refused until the deadline has passed (`too_early`, with the time), and by a build that does not have the game. The report closes the table and moves no money.
3. **Somebody else confirms it:** `POST /v1/rounds/<roundId>/stuck/confirm`. The same name is refused, by the engine and by a trigger. The engine tries once more. Then the round is `VOIDED` with `cannot_finish`, and **every stake goes back**, also those on kinds that had lost.
4. **Those who had bet on the bonus had won something, and nobody knows what.** They get their stake. Whether they get more is for your rules and your licence to say; pay it through the back office (`operator_actions` has the result of the wheel under `known`).
5. Open the table again with `PATCH /v1/tables/:id`.

- The engine believes the names it is told. That two people stand behind them is for your procedure.
- Every verification reports such a round as `voided_after_draw`, on purpose. Somebody who can cut the engine off from the RNG service, and has a second person, could call off rounds with high stakes on a bonus. They would not know its result. Compare who had bet.

## Verification

In addition to [what is checked for every round](rgs-operations.md#verification), `bonus` means: the first draws lead to another bonus, or to none; its draws were not made in their order, or before the wheel had stopped for everybody; or the stored time for the show is another one. `payout` covers what was cut too.

| Change in the database | Found by |
|---|---|
| A draw of the wheel or of a bonus | While the round runs: the engine stops. Later: event chain, draw log, result worked out again. Also if all hash chains of the engine are rewritten, by the draw log |
| The announcement, its plan or its time | Event chain, and worked out again from the first draws |
| `maxWin`, the layout or any weight in a stored configuration | Its hash, which each round knows |
| A payout, or what it was cut from | Event chain and ledger, and worked out again |

Triggers refuse nearly all of this first. **Not found:** a rewrite that is consistent in the databases of engine, RNG service and ledger. **Not covered:** payouts are worked out again by the code that paid; that it is right is shown by its tests, which compare it with a second implementation.

**Who can know a result early?** Nobody before betting ends, for it does not exist. Between the draw and the page some seconds pass in which the databases, the API and the events have it, and no bet is taken. There is no seed of the player at this table, so a player has to trust the log and the audit: that is so at every live table here.

## Upgrading

The gateway first, for it must know `rgs.round.bonus` and the reason `cannot_finish`, then the engine, then the website. Create wheel tables after that. Migration `009_bonus_rounds.sql` adds four columns to `rounds`, one to `bets`, and replaces three guards; rounds of other games are not touched. Instances of an older engine must not run next to the new one once a wheel table is open: they do not know the state `BONUS`.

## Tests

| What | How |
|---|---|
| Rules, returns, engine, verifier, crashes, concurrency, 500 000 rounds, 400 000 bonuses | `npm test` |
| 6 million rounds with the real generator, some minutes | `npm run test:slow -- services/rgs/test/wheel` |
| In a browser | `npm run test:e2e` |
| Kafka and `SIGKILL` | `npm run test:kafka` |

For tests there is `money-wheel-scripted`, with draws that are named in its configuration. It needs `ALLOW_TEST_GAMES=true`, which the engine refuses unless `NODE_ENV` is `test` or `development`.
