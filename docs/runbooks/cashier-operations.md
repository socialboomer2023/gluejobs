# Cashier: operations

`services/cashier` takes deposits. Design and failure analysis: decision 8 in `docs/superpowers/plans/2026-12-29-gateway-cashier-backoffice-web.md`.

> **There is no real payment provider.** The only one is a sandbox inside the cashier that accepts published test cards and moves no money. It does not start unless `NODE_ENV` is exactly `development` or `test` and `PAYMENTS_MODE=sandbox`. In production the cashier runs with `PAYMENTS_MODE=none` and answers `PAYMENTS_UNAVAILABLE`.

## Life of a deposit

```
CREATED ──> AUTHORIZING ──> AUTHORIZED ──> CREDITED ──> REFUNDED   (by the back office)
   │             │              └────────> FAILED                  (charged, not credited, refunded)
   ├─> DECLINED  ├─> DECLINED
   └─> EXPIRED   └─> EXPIRED
```

1. The rules are asked: status, exclusion, jurisdiction, KYC, deposit limits. A denial is final for this deposit.
2. The card is charged under `charge:<deposit id>`.
3. The wallet asks the rules again and posts `deposit:<deposit id>` to the ledger.

Each step can be repeated, and a worker (`WORKER_INTERVAL_MS`, any number of instances) goes on with what was interrupted. `deposit_transitions` keeps every change.

| `reason` | |
|---|---|
| `rules:<rule>` | Which rule refused. With `FAILED`: it refused **after** the charge, and the card got its money back |
| `card_declined`, `insufficient_funds`, `expired_card` | From the provider |
| `timeout` | Not decided within 30 minutes |

## Settings

Besides the [common ones](gateway-operations.md#settings-of-every-service): `LEDGER_URL`, `RULES_URL`, `WALLET_URL`, `PAYMENTS_MODE`, `CASHIER_CURRENCIES` (per currency the provider and the smallest and largest amount in minor units; a currency that is not named takes no deposits), `PSP_WEBHOOK_SECRET`, `SANDBOX_PROCESSING_MS`.

The times in `DEFAULT_TIMINGS` are part of the safety. `creditQuietMs` (10 minutes) must exceed the longest time for which a request to the ledger can still take effect after its sender has given up, `chargeQuietMs` (2 minutes) the same for the provider. If they are too short, a deposit can be refunded **and** credited.

## Cards

Number and security code pass through gateway and cashier in memory, are exchanged for a token, and are stored and logged nowhere. A test looks for them in all tables and logs. A number that is not one of the test cards is refused before anything else, and not repeated in the answer.

**With a real provider this path must go.** Cards must then be typed into a form of the provider, or the whole platform falls under PCI DSS. Only `PaymentProvider` is meant for real ones, not `CardVault`.

## Notifications of the provider

`POST /v1/psp/webhooks` at the gateway, with `x-psp-signature: t=<seconds>,v1=<HMAC-SHA256 of "t.body">`. Older than 5 minutes: refused. Each event id counts once. What a notification says is not believed; it makes the worker ask the provider.

## Alarms

`gp_deposits_total{state}` counts the states that deposits reach ([metrics](gateway-operations.md#metrics)). Look at the share of `DECLINED`, `FAILED` and `EXPIRED`, and at `AUTHORIZED` without as many `CREDITED`.

| In the log | Meaning | What to do |
|---|---|---|
| `credit` / `the card has been charged, but the credit was refused` | Usually an exclusion that came in between | Nothing: the refund follows. Check that it did: `refund_state = 'DONE'` |
| `advance` with growing `attempts` | A service behind does not answer | See to that service. The deposit waits |
| **`CREDITED_AND_REFUNDED`** | The ledger has the credit of a refunded deposit | The player has money that nobody paid. Correct it with an [adjustment](backoffice-operations.md#adjustments), and find out why a request lived longer than `creditQuietMs` |

```sql
-- charged, and not yet with the player or back on the card
select deposit_id, state, reason, refund_state, attempts, last_charge_at from deposits
where state = 'AUTHORIZED' or refund_state in ('REQUESTED', 'DEBITED', 'REVERSING') order by last_charge_at;
```

## Refunds

Only through the back office, by two people, only the whole amount, and only while the player still has the money. The ledger entry is `deposit_refund`. If the provider refuses, `deposit_refund_reversal` gives the player the money back. A refund does not give back room in the deposit limit of the period.

## Known limits

- No withdrawals, no partial refunds, no chargebacks, no fees, no settlement files, no comparison with a provider's own list.
- One provider per currency.
- `sandbox_cards` keeps tokens for ever.
- A deposit whose provider is no longer configured stays as it is until it is configured again.
