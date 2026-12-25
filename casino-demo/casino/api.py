"""HTTP API (FastAPI). In production each service has its own API behind the gateway;
here one app exposes them all so the demo runs as a single process.

Run:  uvicorn casino.api:app --reload      (uses ./demo-data)
Docs: http://127.0.0.1:8000/docs
"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

import re
import sqlite3
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Header, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect
from typing import Annotated
from pydantic import BaseModel, Field

from .compliance import ComplianceError
from .games import ADJUSTABLE_SLOTS, GAMES, MAX_WIN_STAKES, SCRATCH_PAYS, SCRATCH_SYMBOLS
from .slots import SLOT_GAMES, slot_specs
from .table_games import FISH, PAIR_PAYS, SHOOTERS, PEG_TABLES, VP_PAYS

TABLE_IDS = {"blackjack", "roulette", "video-poker", "peg-drop", "gem-mines", "baccarat", "multihand-blackjack",
             "pairs-blackjack", "pharaoh-mines", "reef-blaster", "mob-hilo", "sky-ace", "koi-catch"}
from .auth import validate_credentials
from .infra import RealClock, readonly_uri
from .platform import Config, Platform
from .sweeps import US_STATES
from .wallet import IdempotencyConflict, InsufficientFunds

STATUS_FOR = {
    "player_not_found": 404, "not_held": 409, "invalid_amount": 422, "invalid_target": 422,
    "stake_out_of_range": 422, "unknown_jurisdiction": 422, "psp_declined": 402,
    "not_logged_in": 401, "bad_credentials": 401, "username_taken": 409, "weak_credentials": 422,
    "staff_not_logged_in": 401, "forbidden": 403, "too_many_attempts": 429, "too_many_signups": 429,
    "too_many_requests": 429, "not_found": 404, "not_pending": 409, "same_person": 403, "invalid_rtp": 422,
    "account_suspended": 403, "invalid_pick": 422, "invalid_cashout": 422, "unknown_game": 404, "invalid_params": 422, "reason_required": 422, "round_in_progress": 409, "round_not_open": 409, "invalid_action": 422,
    "underage": 403, "code_expired": 409, "region_blocked": 403, "invalid_state": 422, "already_claimed": 409, "not_available": 409, "amoe_limit": 429,
    "playthrough_not_met": 409, "insufficient_redeemable": 422, "below_minimum": 422, "daily_limit": 429, "weekly_limit": 429,
    "aml_case_open": 409, "segregation_of_duties": 403, "not_stuck": 409, "not_open": 409, "psp_ambiguous": 409, "psp_mismatch": 409,
    "payment_unconfirmed": 502, "payout_unconfirmed": 502, "mfa_required": 401, "mfa_not_enrolled": 403, "too_recent": 409,
    "account_not_available": 403, "limit_too_high": 422, "store_closed": 409, "loss_limit": 403, "terms_required": 422, "account_closed": 403,
    "maintenance": 503, "payments_unsettled": 409, "case_reported": 409, "return_to_card_first": 409, "cash_closed": 403, "balance_left": 409, "debt_open": 409,
    "payout_method_required": 409, "payout_method_waiting": 409, "payout_method_rejected": 422, "purchase_hold": 409, "psp_cancel_unconfirmed": 409,
    "approval_changed": 409, "approval_expired": 409, "requester_inactive": 409, "outdated": 409, "round_moved_on": 409, "too_many_open": 429, "not_refundable": 409, "coins_already_used": 409, "bad_signature": 401, "event_conflict": 409,
}
WEB = Path(__file__).resolve().parent / "web"


# What a player may see of their own records. Everything else stays inside: a note such as "police request" or "sanctions match" would
# warn the person it is about, which can be an offence (audit FM3-017). New columns are therefore hidden until they are listed here.
PLAYER_FIELDS = ("player_id", "name", "dob", "email", "jurisdiction", "currency", "kyc_status", "created_at", "daily_deposit_limit", "pending_limit",
                 "pending_limit_at", "daily_loss_limit", "pending_loss_limit", "pending_loss_limit_at", "self_excluded_until")
PAYMENT_FIELDS = ("payment_id", "purchase_id", "redemption_id", "request_id", "player_id", "direction", "package_id", "price", "gc", "sc", "amount",
                  "currency", "status", "created_at", "usd_amount", "fee_pct", "hold_until", "dest_kind", "dest_label", "parts", "total", "refunded",
                  "code", "received_on", "instructions")


def player_view(p: dict) -> dict:
    return {**{k: p[k] for k in PLAYER_FIELDS if k in p}, "suspended": bool(p.get("suspended_reason"))}


def payment_view(r: dict) -> dict:
    out = {k: r[k] for k in PAYMENT_FIELDS if k in r}
    if out.get("status") == "held":                 # 'held' would tell the player that a compliance case is open
        out["status"] = "pending_review"
    return out


def _mask_name(name: str | None) -> str:
    parts = (name or "").split()
    return " ".join(p[:1] + "***" for p in parts) or "***"


# Whole-number money fields: JSON true/false and floats are rejected (strict) and absurdly large values are refused instead of
# overflowing downstream (audit FM-048 / FM-055).
Minor = Annotated[int, Field(strict=True, gt=0, le=10**12)]


class RegisterIn(BaseModel):
    name: str
    dob: str = Field(description="YYYY-MM-DD")
    country: str
    jurisdiction: str


class DepositIn(BaseModel):
    player_id: str
    amount: Minor = Field(description="minor units")
    card_token: str = "tok_visa"


class WithdrawalIn(BaseModel):
    player_id: str
    amount: Minor


class RoundIn(BaseModel):
    player_id: str
    stake: Minor
    target: Annotated[int, Field(strict=True, ge=0, le=10**6)]
    client_seed: str = "demo"


class LimitIn(BaseModel):
    daily_deposit_limit: Minor = Field(description="minor units")


class ExclusionIn(BaseModel):
    days: int = Field(strict=True, gt=0, le=3650)


class ReviewIn(BaseModel):
    approve: bool


class StuckIn(BaseModel):
    kind: str = Field(pattern="^(payment|redemption|purchase|refund)$")
    id: str = Field(min_length=8, max_length=64)


class CaseResolveIn(BaseModel):
    outcome: str = Field(pattern="^(cleared|reported|escalated|released)$")
    note: str = Field(min_length=3, max_length=300)


class NoteIn(BaseModel):
    note: str = Field(min_length=3, max_length=300)


class MessageCloseIn(NoteIn):
    event_id: str = Field(min_length=1, max_length=200)


class CaseOpenIn(BaseModel):
    note: str = Field(min_length=3, max_length=300)


class LossLimitIn(BaseModel):
    daily_loss_limit: Minor | None = Field(description="minor units per day; null asks for no limit")


class PayoutMethodIn(BaseModel):
    token: str = Field(pattern=r"^tok_bank_[A-Za-z0-9_]{3,40}$", description="PSP token. Account numbers never reach this server.")
    password: str = Field(max_length=200)


class CloseIn(BaseModel):
    password: str = Field(max_length=200)
    erase: bool = False


class TermsIn(BaseModel):
    version: str = Field(max_length=40)


class RefundIn(BaseModel):
    amount: Minor | None = Field(default=None, description="cents; empty = everything that is left")
    reason: str = Field(min_length=3, max_length=200)
    allow_used: bool = False
    idempotency_key: str = Field(min_length=1, max_length=80)


class PrivacyDecisionIn(BaseModel):
    outcome: str = Field(pattern="^(done|cancelled)$")
    note: str = Field(min_length=3, max_length=300)


class PasswordChangeIn(BaseModel):
    old_password: str = Field(max_length=200)
    new_password: str = Field(max_length=200)


class SignupIn(BaseModel):
    username: str = Field(max_length=40)
    password: str = Field(max_length=200)
    name: str = Field(max_length=100)
    dob: str = Field(max_length=10, description="YYYY-MM-DD")
    jurisdiction: str = "JUR-A"
    state: str | None = Field(default=None, max_length=2, description="US state (sweepstakes accounts)")
    ref: str | None = Field(default=None, max_length=20, description="a friend's referral code")
    email: str | None = Field(default=None, max_length=254, pattern=r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")
    accepted_terms: str | None = Field(default=None, max_length=40, description="the version of the terms the player accepted")


class PurchaseIn(BaseModel):
    package_id: str = Field(max_length=40)
    idempotency_key: str = Field(max_length=80)
    card_token: str = Field(default="tok_visa", pattern=r"^tok_[a-z_]{3,24}$", description="PSP token. The card number never reaches this server.")


class ClaimIn(BaseModel):
    kind: str = Field(max_length=40)


class SettingIn(BaseModel):
    key: str = Field(max_length=40)
    value: object


class CreditIn(BaseModel):
    player: str = Field(max_length=80, description="username or player_id")
    amount: Minor = Field(description="minor units")
    reason: str = Field(default="Top-up", max_length=200)
    idempotency_key: str = Field(min_length=1, max_length=80, description="required: a retry with the same key can never credit twice")
    coin: str | None = Field(default=None, max_length=3, description="GC or SC for sweepstakes players")


class ActIn(BaseModel):
    round_id: str
    action: str
    params: dict = {}
    seq: int | None = Field(default=None, strict=True, ge=0, le=10_000, description="moves already made in this round; lets a lost answer be asked for again")


class LoginIn(BaseModel):
    username: str = Field(max_length=40)
    password: str = Field(max_length=200)
    otp: str | None = Field(default=None, max_length=6, pattern=r"^[0-9]{0,6}$", description="staff only: authenticator code")


class AmountIn(BaseModel):
    amount: Minor = Field(description="minor units (cents)")
    idempotency_key: str = Field(max_length=80)


class PlayIn(BaseModel):
    game_id: str = Field(max_length=60)
    stake: Minor
    params: dict = {}
    client_seed: str = Field(default="demo", max_length=64, pattern=r"^[A-Za-z0-9_-]*$")
    coin: str | None = Field(default=None, max_length=4, description="GC or SC")
    idempotency_key: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_-]*$",
                                        description="optional: sending the same key again returns the original round instead of a second one")

    def round_key(self, player_id: str) -> str | None:
        return f"{player_id}:{self.idempotency_key}" if self.idempotency_key else None


class SuspendIn(BaseModel):
    suspend: bool
    reason: str = Field(default="", max_length=200)
    compliance: bool = Field(default=False, description="fraud, dispute or legal reason: only finance or an admin can lift it")


class RtpIn(BaseModel):
    game_id: str
    rtp_bp: int = Field(description="basis points: 9600 = 96.00%. Allowed: 7500 up to 9600, or up to the designed return of the game where that is higher")


class DecisionIn(BaseModel):
    approve: bool
    received_on: str | None = Field(default=None, max_length=10, description="free entry only: the day the card arrived, YYYY-MM-DD")
    note: str = Field(default="", max_length=300)


def _plain_case(c) -> dict:
    """What support sees. That the authorities were told, and by whom, is for finance and admins: every further person who knows can warn the
    player, which can be an offence (audit TS4-025)."""
    c = {k: v for k, v in dict(c).items() if k != "reported_by"}
    return {**c, "status": "escalated" if c["status"].startswith("reported") else c["status"]}


def create_app(platform: Platform, legacy_api: bool = False) -> FastAPI:
    """`legacy_api=True` adds the original unauthenticated batch-demo routes (player id in the request body, caller
    chooses the country). They exist ONLY so the traffic simulator and its end-to-end test can run; they are
    refused in CASINO_ENV=prod and the production entry point never enables them."""
    P = platform
    cfg: Config = P.config
    if legacy_api and cfg.env == "prod":
        raise SystemExit("legacy_api is for the simulator only and cannot be enabled in prod")
    problems = cfg.startup_problems(P.staff.count(), P.staff.count_without_mfa(), P.staff.count_admins())
    if problems:
        raise SystemExit(f"Refusing to start in CASINO_ENV=prod (data folder: {P.data_dir.resolve()}):\n  - " + "\n  - ".join(problems))

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        P.start_session()
        P.monitor.start()
        yield
        P.monitor.stop()
        P.anchor("stop")

    prod = cfg.env == "prod"
    app = FastAPI(title="Casino platform", version="1.0.0", lifespan=lifespan,
                  docs_url=None if prod else "/docs", redoc_url=None, openapi_url=None if prod else "/openapi.json")
    # SQLite is single-writer, so API calls run one at a time (Aurora would not need this).
    # It must be an asyncio lock: a threading lock held across `await` freezes the event loop.
    lock = asyncio.Lock()
    app.state.platform = platform

    def client_ip(request: Request) -> str:
        if cfg.trust_proxy:
            fwd = request.headers.get("x-forwarded-for")
            if fwd:
                # Count from the RIGHT: each trusted proxy appends the address it saw, so entries to the left of that are
                # client-supplied and can be forged (audit FM-031). `trusted_proxy_hops` = number of proxies in front of us.
                parts = [x.strip() for x in fwd.split(",") if x.strip()]
                idx = len(parts) - max(1, cfg.trusted_proxy_hops)
                if idx >= 0:
                    return parts[idx]
        return request.client.host if request.client else "unknown"

    MAX_BODY_BYTES = 1_000_000          # request bodies above this are refused (audit TS-028)
    SMALL_BODY = {"/api/play": 16_000, "/api/act": 16_000}      # the largest real one is 60 roulette bets, about 4 kB (FM3-012)
    # These routes take the lock themselves, only for their short database steps: the deliberately slow password hashing (and the
    # cached public configuration) must not keep every other player waiting (audit FM3-006, FM3-056).
    SELF_LOCKING = {"/api/login", "/api/signup", "/api/change-password", "/api/staff/login", "/api/config", "/api/payout-method", "/api/close-account",
                    # long checks: they read through the monitor's own connection (audit FM3-038, FM3-083)
                    "/api/backoffice/summary", "/api/backoffice/health", "/api/backoffice/ledger", "/api/backoffice/audit"}
    hash_slots = asyncio.Semaphore(max(1, min(4, (os.cpu_count() or 2) - 1)))       # leave a core for the players

    async def locked(fn, *args):
        async with lock:
            return await run_in_threadpool(fn, *args)

    async def hashing(fn, *args):
        async with hash_slots:
            return await run_in_threadpool(fn, *args)

    BODY_READ_TIMEOUT_S = 10.0          # a client that trickles its body is dropped before it can take the lock (FM-004)

    @app.middleware("http")
    async def serialize(request: Request, call_next):
        # Read the whole request body BEFORE taking the global lock. Previously the lock was held while the route read the
        # body, so one half-open POST froze every other request (audit FM-004). /healthz needs neither body nor lock.
        if request.url.path == "/healthz":
            return await call_next(request)
        max_body = SMALL_BODY.get(request.url.path, MAX_BODY_BYTES)
        declared = request.headers.get("content-length")
        if declared and declared.isdigit() and int(declared) > max_body:
            return JSONResponse({"error": "body_too_large"}, status_code=413)
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            try:
                async def _read() -> bytes:
                    buf = bytearray()
                    async for chunk in request.stream():
                        buf += chunk
                        if len(buf) > max_body:
                            raise OverflowError
                    return bytes(buf)
                request._body = await asyncio.wait_for(_read(), BODY_READ_TIMEOUT_S)   # cached: route handlers re-use it
            except asyncio.TimeoutError:
                return JSONResponse({"error": "request_timeout"}, status_code=408)
            except OverflowError:
                return JSONResponse({"error": "body_too_large"}, status_code=413)
            except ClientDisconnect:
                return JSONResponse({"error": "client_disconnected"}, status_code=400)
        t0 = time.perf_counter()
        own_lock = request.url.path in SELF_LOCKING
        if not own_lock:
            P.metrics.waiting += 1
            try:
                await lock.acquire()
            finally:
                P.metrics.waiting -= 1
        t1 = time.perf_counter()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
        finally:
            if not own_lock:
                lock.release()
            P.metrics.record(request.url.path == "/api/play", (time.perf_counter() - t1) * 1000, (t1 - t0) * 1000, status)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        if request.url.path not in ("/docs", "/openapi.json"):      # Swagger UI (dev only) loads its own assets from a CDN
            # The pages are self-contained but use inline script/style, so 'unsafe-inline' stays until they are refactored;
            # everything else (other origins, plugins, framing, base-tag injection, form posts elsewhere) is shut (audit FM-047).
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; object-src 'none'; "
                "base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        if prod:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        return response

    @app.exception_handler(ComplianceError)
    async def compliance_error(_: Request, exc: ComplianceError):
        return JSONResponse(status_code=STATUS_FOR.get(exc.code, 403), content={"error": exc.code, "detail": str(exc)})

    @app.exception_handler(UnicodeEncodeError)
    async def broken_text(_: Request, exc: UnicodeEncodeError):
        return JSONResponse(status_code=422, content={"error": "invalid_params", "detail": "the text contains characters that cannot be stored"})

    @app.exception_handler(IdempotencyConflict)
    async def idem_conflict(_: Request, exc: IdempotencyConflict):
        return JSONResponse(status_code=409, content={"error": "idempotency_conflict", "detail": "that key was already used for a different request"})

    @app.exception_handler(InsufficientFunds)
    async def insufficient(_: Request, exc: InsufficientFunds):
        return JSONResponse(status_code=402, content={"error": "insufficient_funds"})

    def throttle(limiter, key: str) -> None:
        """Count this request against a per-player window and refuse it when the window is full (audit FM-058)."""
        limiter.check(key)
        limiter.fail(key)

    # ---- who is calling, and from where --------------------------------------------------
    def bearer(authorization: str | None) -> str | None:
        return authorization.split(" ", 1)[1] if authorization and " " in authorization else None

    def me(authorization: str | None) -> dict:
        return P.players.get(P.auth.player_for(bearer(authorization)))

    def where(p: dict, request: Request) -> str:
        """The player's country comes from the server side only. The browser's own claim is ignored.
        With CASINO_GEO_HEADER set, it is the header your trusted proxy/CDN writes (which must strip any copy
        sent by the client). Without it (demo mode) every player is treated as being in their licence's country."""
        if cfg.geo_header:
            c = request.headers.get(cfg.geo_header)
            if not c:
                raise ComplianceError("geo_blocked", "your location could not be determined")
            return c.strip().upper()
        return P.jurisdictions[p["jurisdiction"]]["allowed_countries"][0]

    def check_region(request: Request) -> None:
        """The visitor's state must be known and open, whatever state the account was opened with (audit FM3-032). Not asked for when a
        prize is collected."""
        if cfg.geo_region_header:
            region = (request.headers.get(cfg.geo_region_header) or "").strip().upper()
            if region not in US_STATES:
                raise ComplianceError("geo_blocked", "your location could not be determined")
            if region in P.sweeps.settings()["blocked_states"]:
                raise ComplianceError("region_blocked", "this is not available where you are")

    def where_to_play(p: dict, request: Request) -> str:
        if sweeps(p):
            check_region(request)
        return where(p, request)

    def sweeps(p: dict) -> bool:
        return P.sweeps.is_sweeps(p)

    def staff_for(authorization: str | None, role: str = "viewer") -> dict:
        s = P.staff.session(bearer(authorization))
        if not P.staff.allowed(s["role"], role):
            raise ComplianceError("forbidden", f"this needs the {role} role (you are {s['role']})")
        return s

    # ---- public pages ---------------------------------------------------------------------
    @app.get("/", include_in_schema=False)
    def index():
        # no-store: a new build is never hidden behind a cached copy of the page
        return FileResponse(WEB / "index.html", headers={"Cache-Control": "no-store"})

    @app.get("/backoffice", include_in_schema=False)
    def backoffice_page():
        return FileResponse(WEB / "backoffice.html", headers={"Cache-Control": "no-store"})

    @app.get("/healthz", include_in_schema=False)
    def healthz():
        """Green only while the database answers. Through a connection of its own, so it never waits for a round."""
        try:
            c = sqlite3.connect(readonly_uri(P.data_dir / "casino.db"), uri=True, timeout=2)
            try:
                c.execute("SELECT 1 FROM players LIMIT 1").fetchone()
            finally:
                c.close()
            P.conn.total_changes            # raises when the server's own connection was closed
        except sqlite3.Error:
            return JSONResponse({"ok": False}, status_code=503)
        return {"ok": True}

    @app.post("/api/client-log", include_in_schema=False)
    async def client_log(request: Request):
        ip = client_ip(request)
        P.log_limiter.check(ip)
        P.log_limiter.fail(ip)
        try:
            body = await request.json()
        except Exception:
            body = {}
        if not isinstance(body, dict):
            body = {"message": body}
        clean = lambda v, n: re.sub(r"[\x00-\x1f\x7f]", " ", str(v))[:n]
        print(f"BROWSER ERROR: {clean(body.get('message'), 500)} | {clean(body.get('agent'), 120)}", flush=True)
        return {"ok": True}

    config_cache: dict = {"key": None, "body": b""}

    def config_key():
        return (P.games.server_seed_hash, tuple(sorted(P.games._rtp.items())), P.sweeps.version)

    @app.get("/api/config")
    async def config():
        if config_cache["key"] != config_key():
            def build():
                key = config_key()
                return key, json.dumps(build_config()).encode()
            key, body = await locked(build)
            config_cache.update(key=key, body=body)
        return Response(config_cache["body"], media_type="application/json")

    def build_config() -> dict:
        factor = P.games.scale_factor
        scratch = factor("gilded-scratch")
        notice = ("Closed trial · payments and identity checks are simulated · no real money moves" if cfg.allow_mock_psp or cfg.env != "prod"
                  else "")
        return {"games": [{"id": k, "name": v[0], "kind": "video-slot" if k in SLOT_GAMES else "table" if k in TABLE_IDS else "classic"}
                          for k, v in GAMES.items()],
                "jurisdictions": {k: {"name": v["name"], "currency": v["currency"], "min_age": v["min_age"],
                                      "country": v["allowed_countries"][0], "max_stake": v["max_stake"],
                                      "model": v.get("model", "cash")}
                                  for k, v in P.jurisdictions.items()
                                  if not cfg.sweeps_only or v.get("model") == "sweepstakes"},
                "sweepstakes": {"only": cfg.sweeps_only, "packages": P.sweeps.packages(),
                                "blocked_states": P.sweeps.settings()["blocked_states"],
                                "amoe_sc": P.sweeps.settings()["amoe"]["sc"], "playthrough_x": P.sweeps.settings()["playthrough_x"],
                                "signup_bonus": P.sweeps.settings()["signup_bonus"], "redeem_fee_pct": P.sweeps.settings()["redemption"]["fee_pct"]},
                "slots": slot_specs({gid: factor(gid) for gid in ADJUSTABLE_SLOTS}),
                "scratch_pays": {s: round(v * scratch, 6) for s, v in zip(SCRATCH_SYMBOLS, SCRATCH_PAYS)},
                "peg_tables": PEG_TABLES, "vp_pays": VP_PAYS, "pair_pays": PAIR_PAYS, "fish": FISH, "shooters": SHOOTERS,
                "shooter_rtp": {},   # return settings are not shown to players
                "rules": {"max_win": {k: v.get("max_win", v["max_stake"] * MAX_WIN_STAKES) for k, v in P.jurisdictions.items()},
                          "open_round_hours": P.games.OPEN_ROUND_TTL_HOURS, "reality_check_minutes": 60,
                          "purchase_hold_days": cfg.purchase_hold_days, "payout_method": cfg.require_payout_method,
                          "return_to_source": cfg.return_to_source},
                "terms_version": cfg.terms_version, "terms_required": cfg.require_terms, "store_open": P.sweeps.store_problem() is None,
                "server_seed_hash": P.games.server_seed_hash, "notice": notice}

    @app.get("/api/fairness")
    def fairness():
        return P.games.fairness()

    # ---- players ---------------------------------------------------------------------------
    def begin_attempt(user: str, ip: str, counters: list) -> None:
        """Refuse when a window is full, otherwise count this attempt now, before the slow password check. `counters` are the
        wrong-password windows; the caller refunds them when the password turns out right."""
        for limiter, key, limit in counters:
            limiter.check(key, limit)
        everything = [(f"{user}|{ip}", None), ("ip|" + ip, 120)]            # correct logins cost the same work, so they count too
        for key, limit in everything:
            P.attempt_limiter.check(key, limit)
        for limiter, key, _ in counters:
            limiter.fail(key)
        for key, _ in everything:
            P.attempt_limiter.fail(key)

    @app.post("/api/signup", status_code=201)
    async def signup(body: SignupIn, request: Request):
        await locked(signup_checks, body, request)
        hashed = await hashing(P.auth.hash_new, body.password)
        return await locked(signup_create, body, hashed, request)

    def signup_checks(body: SignupIn, request: Request) -> None:
        ip = client_ip(request)
        P.signup_limiter.check(ip)
        P.signup_limiter.fail(ip)
        if not P.auth.username_free(body.username):
            raise ComplianceError("username_taken", "that username is taken")
        P.privacy.check_terms(body.accepted_terms)
        validate_credentials(body.username, body.password)          # reject bad credentials BEFORE any player or bonus exists (FM2-021)

    def signup_create(body: SignupIn, hashed: tuple[str, str], request: Request) -> dict:
        jname = next((k for k, v in P.jurisdictions.items() if v.get("model") == "sweepstakes"), body.jurisdiction) \
            if cfg.sweeps_only else body.jurisdiction
        jur = P.jurisdictions.get(jname)
        if not jur:
            raise ComplianceError("unknown_jurisdiction")
        country = where({"jurisdiction": jname}, request)
        if jur.get("model") == "sweepstakes":
            check_region(request)
        if country not in jur["allowed_countries"]:
            raise ComplianceError("geo_blocked", "this is not available where you are")
        try:
            with P.wallet.atomic():          # player + bonus + login credentials: all of it, or none of it (FM2-021)
                p = P.register(body.name, body.dob, country, jname, body.state, body.ref)
                if body.email:
                    P.conn.execute("UPDATE players SET email=? WHERE player_id=?", (body.email, p["player_id"]))
                if body.accepted_terms:
                    P.privacy.accept_terms(p["player_id"], body.accepted_terms)
                P.auth.create_user(body.username, body.password, p["player_id"], hashed)
        except ValueError:
            raise ComplianceError("invalid_params", "date of birth must be YYYY-MM-DD")
        return {"token": P.auth.open_session(p["player_id"]), "player": player_view(P.players.get(p["player_id"]))}

    @app.post("/api/login")
    async def login(body: LoginIn, request: Request):
        ip, user = client_ip(request), body.username.strip().lower()
        # Keyed by username AND address: an attacker cannot lock a victim out from their own address (audit FM-031).
        # A much looser per-username ceiling still slows a distributed guessing run.
        pair = f"{user}|{ip}"
        begin_attempt(user, ip, [(P.login_limiter, pair, None), (P.login_user_limiter, user, None), (P.ip_limiter, ip, None)])
        salt, iters = await locked(P.auth.login_params, body.username)
        digest = await hashing(P.auth.hash_with, body.password, salt, iters)
        token = await locked(P.auth.login, body.username, body.password, digest)
        P.login_limiter.reset(pair)
        P.login_user_limiter.undo(user)
        P.ip_limiter.undo(ip)
        return {"token": token}

    @app.post("/api/change-password")
    async def change_password(body: PasswordChangeIn, authorization: str | None = Header(None)):
        pid = (await locked(me, authorization))["player_id"]
        key = f"pw|{pid}"
        P.login_limiter.check(key)
        P.login_limiter.fail(key)
        salt, iters = await locked(P.auth.password_params, pid)
        old_digest = await hashing(P.auth.hash_with, body.old_password, salt, iters)
        hashed = await hashing(P.auth.hash_new, body.new_password)
        n = await locked(lambda: P.auth.change_password(pid, body.old_password, body.new_password, keep_token=bearer(authorization),
                                                        old_digest=old_digest, hashed=hashed))
        P.login_limiter.undo(key)
        return {"ok": True, "other_sessions_revoked": n}

    @app.post("/api/logout-everywhere")
    def logout_everywhere(authorization: str | None = Header(None)):
        return {"ok": True, "revoked": P.auth.logout_everywhere(me(authorization)["player_id"], keep_token=bearer(authorization))}

    @app.post("/api/logout")
    def logout(authorization: str | None = Header(None)):
        if bearer(authorization):
            P.auth.logout(bearer(authorization))
        return {"ok": True}

    @app.get("/api/me")
    def get_me(authorization: str | None = Header(None)):
        p = player_view(me(authorization))
        p["terms_due"] = P.privacy.terms_due(p["player_id"])
        p["payout_method"] = P.payouts.view(p["player_id"])
        p["balance"] = P.wallet.player_balance(p["player_id"])
        if sweeps(p):
            p["sweeps"] = P.sweeps.overview(p["player_id"])          # a read never pays a reward (FM2-025); see ui_play / purchase
            p["balance"] = p["sweeps"]["balances"]["gc"]
            p["currency"] = "GC"
        p["pending_withdrawal"] = P.wallet.balance(f"player:{p['player_id']}:pending_withdrawal")
        p["withdrawals"] = [payment_view(dict(r)) for r in P.conn.execute(
            "SELECT payment_id, amount, status, created_at FROM payments WHERE player_id=? AND direction='withdrawal' "
            "ORDER BY created_at DESC LIMIT 5", (p["player_id"],)).fetchall()]
        return p

    def money_result(r: dict, **extra):
        """A repeated request whose first try is still unanswered by the provider is not a success (audit FM3-044)."""
        out = {**payment_view(r), **extra}
        return JSONResponse(out, status_code=202) if r["status"] == "pending" else out

    @app.post("/api/deposit", status_code=201)
    def ui_deposit(body: AmountIn, request: Request, authorization: str | None = Header(None)):
        p = me(authorization)
        throttle(P.money_limiter, p["player_id"])
        if sweeps(p):
            raise ComplianceError("not_available", "buy Gold Coins in the Store")
        return money_result(P.payments.deposit(p["player_id"], body.amount, "tok_visa", where(p, request), body.idempotency_key))

    @app.post("/api/withdraw", status_code=201)
    def ui_withdraw(body: AmountIn, request: Request, authorization: str | None = Header(None)):
        p = me(authorization)
        throttle(P.money_limiter, p["player_id"])
        if sweeps(p):
            raise ComplianceError("not_available", "redeem Sweeps Coins from your account page")
        return payment_view(P.payments.request_withdrawal(p["player_id"], body.amount, where(p, request), body.idempotency_key))

    @app.post("/api/play", status_code=201)
    def ui_play(body: PlayIn, request: Request, authorization: str | None = Header(None)):
        p = me(authorization)
        throttle(P.play_limiter, p["player_id"])
        r = P.games.play_game(p["player_id"], body.game_id, body.stake, body.params, where_to_play(p, request),
                              body.client_seed, coin=body.coin, round_id=body.round_key(p["player_id"]))
        if sweeps(p):
            P.sweeps.check_referral(p["player_id"])                   # the referral reward is earned by the friend's first round
        return r

    @app.post("/api/act")
    def ui_act(body: ActIn, request: Request, authorization: str | None = Header(None)):
        p = me(authorization)
        throttle(P.play_limiter, p["player_id"])
        return P.games.act(p["player_id"], body.round_id, body.action, body.params, where(p, request), body.seq)

    @app.get("/api/play-session")
    def ui_play_session(authorization: str | None = Header(None)):
        """How long the player has been playing without half an hour's break, for the reality check after a reload (audit TS4-026)."""
        return P.games.play_session(me(authorization)["player_id"])

    @app.get("/api/open-round")
    def ui_open_round(game_id: str, authorization: str | None = Header(None)):
        pid = me(authorization)["player_id"]
        throttle(P.play_limiter, pid)
        return {"round": P.games.open_round(pid, game_id)}

    @app.get("/api/jackpots")
    def ui_jackpots(coin: str = "cash"):
        return P.games.jackpots(coin)

    # ---- sweepstakes: store, rewards, free entry, redemptions ------------------------------------------
    def sweeps_player(authorization: str | None) -> dict:
        p = me(authorization)
        if not sweeps(p):
            raise ComplianceError("not_available", "this account does not use coins")
        return p

    @app.post("/api/store/purchase", status_code=201)
    def ui_purchase(body: PurchaseIn, request: Request, authorization: str | None = Header(None)):
        p = sweeps_player(authorization)
        throttle(P.money_limiter, p["player_id"])
        r = P.sweeps.purchase(p["player_id"], body.package_id, body.card_token, where_to_play(p, request), body.idempotency_key)
        return money_result(r, balances=P.coins.balances(p["player_id"]))

    @app.get("/api/rewards")
    def ui_rewards(authorization: str | None = Header(None)):
        return P.sweeps.rewards(sweeps_player(authorization)["player_id"])

    @app.post("/api/rewards/claim", status_code=201)
    def ui_claim(body: ClaimIn, request: Request, authorization: str | None = Header(None)):
        p = sweeps_player(authorization)
        out = P.sweeps.claim(p["player_id"], body.kind, where_to_play(p, request))
        return {**out, "balances": P.coins.balances(p["player_id"])}

    @app.get("/api/amoe")
    def ui_amoe_list(authorization: str | None = Header(None)):
        return [payment_view(r) for r in P.sweeps.amoe_list(sweeps_player(authorization)["player_id"])]

    @app.post("/api/amoe", status_code=201)
    def ui_amoe_new(request: Request, authorization: str | None = Header(None)):
        p = sweeps_player(authorization)
        return payment_view(P.sweeps.amoe_request(p["player_id"], where_to_play(p, request)))

    @app.post("/api/redeem", status_code=201)
    def ui_redeem(body: AmountIn, request: Request, authorization: str | None = Header(None)):
        p = sweeps_player(authorization)
        throttle(P.money_limiter, p["player_id"])
        return payment_view(P.sweeps.redeem(p["player_id"], body.amount, where(p, request), body.idempotency_key))

    @app.get("/api/redemptions")
    def ui_redemptions(authorization: str | None = Header(None)):
        return [payment_view(r) for r in P.sweeps.redemptions_for(sweeps_player(authorization)["player_id"])]

    @app.get("/api/history")
    def ui_history(authorization: str | None = Header(None)):
        return P.games.history(me(authorization)["player_id"])

    @app.post("/api/deposit-limit")
    def ui_limit(body: LimitIn, authorization: str | None = Header(None)):
        return player_view(P.players.set_deposit_limit(me(authorization)["player_id"], body.daily_deposit_limit))

    @app.post("/api/loss-limit")
    def ui_loss_limit(body: LossLimitIn, authorization: str | None = Header(None)):
        return player_view(P.players.set_loss_limit(me(authorization)["player_id"], body.daily_loss_limit))

    @app.post("/api/self-exclusion")
    def ui_exclude(body: ExclusionIn, authorization: str | None = Header(None)):
        return player_view(P.players.self_exclude(me(authorization)["player_id"], body.days))

    # ---- payout account, terms, own data, closing (audit FM3-043, FM3-037) ----------------------------------
    async def right_password(authorization: str | None, password: str) -> str:
        pid = (await locked(me, authorization))["player_id"]
        key = f"pw|{pid}"
        P.login_limiter.check(key)
        P.login_limiter.fail(key)
        salt, iters = await locked(P.auth.password_params, pid)
        digest = await hashing(P.auth.hash_with, password, salt, iters)
        await locked(P.auth.confirm_password, pid, digest)
        P.login_limiter.undo(key)
        return pid

    @app.get("/api/payout-method")
    async def ui_payout_method(authorization: str | None = Header(None)):
        return await locked(lambda: {"method": P.payouts.view(me(authorization)["player_id"])})

    @app.post("/api/payout-method", status_code=201)
    async def ui_payout_method_set(body: PayoutMethodIn, authorization: str | None = Header(None)):
        """Asks for the password again: a stolen session must not be enough to send prizes to another account."""
        pid = await right_password(authorization, body.password)
        return {"method": await locked(P.payouts.add, pid, body.token)}

    @app.post("/api/accept-terms")
    def ui_accept_terms(body: TermsIn, authorization: str | None = Header(None)):
        pid = me(authorization)["player_id"]
        if body.version != cfg.terms_version:
            raise ComplianceError("terms_required", "please read and accept the current terms")
        P.privacy.accept_terms(pid, body.version)
        return {"ok": True}

    @app.get("/api/my-data")
    def ui_my_data(authorization: str | None = Header(None)):
        pid = me(authorization)["player_id"]
        throttle(P.money_limiter, pid)
        return P.privacy.export(pid)

    @app.post("/api/close-account")
    async def ui_close(body: CloseIn, authorization: str | None = Header(None)):
        """Asks for the password: a stolen session or a borrowed phone must not be enough to close an account."""
        pid = await right_password(authorization, body.password)

        def close() -> dict:
            r = P.privacy.close(pid, body.erase)
            P.auth.logout_everywhere(pid)
            return r
        return await locked(close)

    # ---- messages from the payment provider (audit FM3-007) ------------------------------------------------
    @app.post("/api/psp/webhook", include_in_schema=False)
    async def psp_webhook(request: Request):
        body = await request.body()
        return await run_in_threadpool(P.disputes.receive, body, request.headers.get("x-webhook-signature"))

    # ---- staff login --------------------------------------------------------------------------
    @app.post("/api/staff/login")
    async def staff_login(body: LoginIn, request: Request):
        ip, user = client_ip(request), body.username.strip().lower()
        key = f"staff:{user}|{ip}"                    # username AND address, so a stranger cannot lock a staff member out (FM-031)
        # 20 per address, not 5: one person's typing mistakes must not lock out everybody in the same office (audit FM3-026)
        counters = [(P.staff_limiter, key, None), (P.staff_limiter, "staffuser:" + user, 50), (P.staff_limiter, "staffip:" + ip, 20)]
        begin_attempt("staff:" + user, ip, counters)

        def password_was_right(clear: bool) -> None:
            for limiter, k, _ in counters:
                limiter.undo(k)
            if clear:
                P.staff_limiter.reset(key)
        salt = await locked(P.staff.login_salt, body.username)
        digest = await hashing(P.staff.hash_with, body.password, salt)
        try:
            r = await locked(P.staff.login, body.username, body.password, body.otp, digest)
        except ComplianceError as e:
            if e.code == "bad_credentials":
                await locked(P.staff.login_failed, user, ip)
            if e.code in ("mfa_required", "mfa_not_enrolled"):       # the password was right; being asked for the code is no failure
                password_was_right(clear=False)
            raise
        password_was_right(clear=True)
        return r

    @app.post("/api/staff/logout")
    def staff_logout(authorization: str | None = Header(None)):
        if bearer(authorization):
            P.staff.logout(bearer(authorization))
        return {"ok": True}

    @app.get("/api/staff/me")
    def staff_me(authorization: str | None = Header(None)):
        return staff_for(authorization)

    # ---- back office (every route needs a staff token with a sufficient role) -------------------
    @app.get("/api/backoffice/summary")
    async def bo_summary(authorization: str | None = Header(None)):
        s = await locked(staff_for, authorization, "viewer")
        ledger = await run_in_threadpool(P.monitor.ledger_recent)
        return {"ledger": ledger, **await locked(summary, P.staff.allowed(s["role"], "support"))}

    def summary(details: bool) -> dict:
        q = lambda sql, *a: [dict(r) for r in P.conn.execute(sql, a).fetchall()]
        return {
            "players": q("SELECT jurisdiction, kyc_status, COUNT(*) n FROM players GROUP BY 1, 2"),
            "games": q("SELECT game_id, COALESCE(coin,'cash') coin, COUNT(*) rounds, SUM(stake) stakes, SUM(payout) payouts, "
                       "SUM(stake) - SUM(payout) ggr FROM game_rounds GROUP BY 1, 2 ORDER BY 1, 2"),
            "aml_cases": q("SELECT CASE WHEN ? THEN rule ELSE 'all' END rule, status, COUNT(*) n FROM aml_cases GROUP BY 1, 2", details),
            "withdrawals_held": [w if details else {**w, "hold_reason": "held", "suspended_reason": "suspended" if w["suspended_reason"] else None} for w in q("SELECT p.payment_id, p.player_id, p.amount, p.created_at, p.hold_reason, pl.suspended_reason, "
                                  "(SELECT COUNT(*) FROM aml_cases c WHERE c.player_id=p.player_id AND (c.status IN ('open','escalated') OR c.status LIKE 'reported%')) AS open_aml_cases "
                                  "FROM payments p JOIN players pl ON pl.player_id=p.player_id "
                                  "WHERE p.direction='withdrawal' AND p.status='held' ORDER BY p.created_at")],
            "sweeps": P.sweeps.summary(),
        }

    @app.get("/api/backoffice/health")
    async def bo_health(fresh: bool = False, authorization: str | None = Header(None)):
        await locked(staff_for, authorization, "viewer")
        st = dict(await run_in_threadpool(P.monitor.fresh, 0 if fresh else 15))
        st["metrics"] = P.metrics.snapshot(300)       # always live
        st["audit_chain_ok"] = await run_in_threadpool(P.monitor.audit_now)
        return st

    @app.get("/api/backoffice/players")
    def bo_players(q: str = "", authorization: str | None = Header(None)):
        s = staff_for(authorization, "viewer")
        mask = not P.staff.allowed(s["role"], "support")
        like = f"%{q.strip().lower()}%"
        rows = P.conn.execute(
            "SELECT u.username, p.player_id, p.name, p.jurisdiction, p.currency, p.kyc_status, p.suspended_reason FROM players p "
            "LEFT JOIN users u ON u.player_id = p.player_id "
            "WHERE ?='%%' OR lower(COALESCE(u.username,'')) LIKE ? OR (? AND lower(p.name) LIKE ?) OR p.player_id LIKE ? "
            "ORDER BY u.username IS NULL, u.username LIMIT 200", (like, like, not mask, like, like)).fetchall()
        out = []
        for r in rows:
            d = {**dict(r), "balance": P.wallet.player_balance(r["player_id"])}
            if P.coins.has_accounts(r["player_id"]):
                b = P.coins.balances(r["player_id"])
                d.update(gc=b["gc"], sc=b["sc"], balance=b["gc"])
            if mask:                      # no name (nor a search that would confirm one), no reason (audit FM3-055)
                d.update(name=_mask_name(d["name"]), suspended_reason="suspended" if d["suspended_reason"] else None)
            out.append(d)
        return out

    @app.get("/api/backoffice/players/{player_id}")
    def bo_player(player_id: str, authorization: str | None = Header(None)):
        s = staff_for(authorization, "viewer")
        if P.staff.allowed(s["role"], "support"):
            d = P.player_profile(player_id)
            if not P.staff.allowed(s["role"], "finance"):
                d["open_aml_cases"] = [_plain_case(c) for c in d["open_aml_cases"]]
            return d
        return {**P.viewer_profile(player_id), "name": _mask_name(P.players.get(player_id)["name"])}

    @app.post("/api/backoffice/players/{player_id}/suspend")
    def bo_suspend(player_id: str, body: SuspendIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "support")
        P.players.get(player_id)
        return P.bo_suspend(s["username"], player_id, body.suspend, body.reason, body.compliance, s["role"])

    @app.post("/api/backoffice/credit", status_code=201)
    def bo_credit(body: CreditIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        return P.bo_credit(s["username"], body.player, body.amount, body.reason, body.idempotency_key, body.coin)

    @app.post("/api/backoffice/debit", status_code=201)
    def bo_debit(body: CreditIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        return P.bo_debit(s["username"], body.player, body.amount, body.reason, body.idempotency_key, body.coin)

    @app.post("/api/backoffice/purchases/{purchase_id}/refund", status_code=201)
    def bo_refund(purchase_id: str, body: RefundIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        return P.bo_refund(s["username"], purchase_id, body.amount, body.reason, body.allow_used, f"{s['username']}|{body.idempotency_key}")

    @app.post("/api/backoffice/players/{player_id}/aml-case", status_code=201)
    def bo_open_case(player_id: str, body: CaseOpenIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "support")
        return P.bo_open_case(s["username"], player_id, body.note)

    @app.get("/api/backoffice/privacy-requests")
    def bo_privacy(authorization: str | None = Header(None)):
        staff_for(authorization, "admin")
        return P.privacy.requests()

    @app.post("/api/backoffice/privacy-requests/{request_id}")
    def bo_privacy_decide(request_id: str, body: PrivacyDecisionIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        r = P.privacy.decide(s["username"], request_id, body.outcome, body.note)
        P.staff.audit(s["username"], "privacy_request_" + body.outcome, {"request_id": request_id, "player_id": r["player_id"], "note": body.note})
        return r

    @app.get("/api/backoffice/tax-report")
    def bo_tax(year: int, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        P.staff.audit(s["username"], "tax_report_viewed", {"year": year})
        return P.privacy.tax_report(year)

    @app.get("/api/backoffice/sweeps/settings")
    def bo_sweeps_settings(authorization: str | None = Header(None)):
        staff_for(authorization, "viewer")
        return {"settings": P.sweeps.settings(), "two_person": cfg.two_person, "two_person_keys": sorted(P.TWO_PERSON_SETTINGS)}

    @app.post("/api/backoffice/sweeps/settings")
    def bo_sweeps_set(body: SettingIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        return P.bo_set_sweeps_setting(s["username"], body.key, body.value)

    @app.get("/api/backoffice/redemptions")
    def bo_redemptions(status: str = "open", offset: int = Query(0, ge=0, le=10**9), authorization: str | None = Header(None)):
        staff_for(authorization, "finance")
        return P.sweeps.redemption_queue(status, offset)

    @app.post("/api/backoffice/redemptions/{rid}/review")
    def bo_redemption_review(rid: str, body: ReviewIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        r = P.sweeps.get_redemption(rid)
        override = False
        if body.approve and (r["status"] == "held" or P.players.open_cases(r["player_id"])):
            s = staff_for(authorization, "admin")       # releasing a redemption past an open AML case is an admin decision (FM-007, FM2-012)
            override = True
        return P.bo_review_redemption(s["username"], rid, body.approve, aml_override=override)

    @app.get("/api/backoffice/amoe")
    def bo_amoe(status: str = "issued", q: str = "", offset: int = Query(0, ge=0, le=10**9), authorization: str | None = Header(None)):
        staff_for(authorization, "support")
        return P.sweeps.amoe_queue(status, q[:60], offset)

    @app.post("/api/backoffice/amoe/{request_id}/review")
    def bo_amoe_review(request_id: str, body: DecisionIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        return P.bo_review_amoe(s["username"], request_id, body.approve, body.note, body.received_on)

    @app.post("/api/backoffice/withdrawals/{payment_id}/review")
    def bo_review(payment_id: str, body: ReviewIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        override = False
        w = P.payments._get(payment_id)
        if body.approve and P.payments.needs_override(w):
            s = staff_for(authorization, "admin")       # paying out past an open AML case is an admin decision (FM-007)
            override = True
        return P.bo_review_withdrawal(s["username"], payment_id, body.approve, aml_override=override)

    @app.get("/api/backoffice/stuck-payments")
    def bo_stuck(authorization: str | None = Header(None)):
        staff_for(authorization, "finance")
        return P.bo_stuck_payments()

    @app.post("/api/backoffice/stuck-payments/resolve")
    def bo_stuck_resolve(body: StuckIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        return P.bo_resolve_stuck(s["username"], body.kind, body.id)

    @app.get("/api/backoffice/provider-messages")
    def bo_messages(authorization: str | None = Header(None)):
        staff_for(authorization, "finance")
        return P.disputes.messages()

    @app.post("/api/backoffice/provider-messages/retry")
    def bo_messages_retry(authorization: str | None = Header(None)):
        staff_for(authorization, "finance")
        return {"done": P.disputes.retry_waiting(), "left": len(P.disputes.messages())}

    @app.post("/api/backoffice/provider-messages/close")
    def bo_message_close(body: MessageCloseIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        return P.bo_close_message(s["username"], body.event_id, body.note)

    @app.post("/api/backoffice/players/{player_id}/settle-debt")
    def bo_settle_debt(player_id: str, authorization: str | None = Header(None)):
        s = staff_for(authorization, "finance")
        return P.bo_settle_debt(s["username"], player_id)

    @app.get("/api/backoffice/recovery")
    def bo_recovery(authorization: str | None = Header(None)):
        staff_for(authorization, "finance")
        return P.recovery.status()

    @app.post("/api/backoffice/recovery/settle")
    def bo_recovery_settle(authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        return P.recovery.settle_all(s["username"])

    @app.post("/api/backoffice/recovery/open")
    def bo_recovery_open(body: NoteIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        return P.bo_reopen(s["username"], body.note)

    @app.get("/api/backoffice/aml-cases")
    def bo_aml_cases(authorization: str | None = Header(None)):
        """Everything that is not decided yet, oldest first (audit FM3-031)."""
        s = staff_for(authorization, "support")
        view = dict if P.staff.allowed(s["role"], "finance") else _plain_case
        return [view(r) for r in P.conn.execute(
            "SELECT c.*, u.username, p.suspended_reason FROM aml_cases c JOIN players p USING (player_id) LEFT JOIN users u USING (player_id) "
            "WHERE c.status IN ('open','escalated') OR c.status LIKE 'reported%' ORDER BY c.opened_at LIMIT 500").fetchall()]

    @app.post("/api/backoffice/aml-cases/{case_id}/resolve")
    def bo_aml_resolve(case_id: str, body: CaseResolveIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        return P.bo_resolve_aml_case(s["username"], case_id, body.outcome, body.note)

    @app.get("/api/backoffice/rtp")
    def bo_rtp(authorization: str | None = Header(None)):
        staff_for(authorization, "viewer")
        return {"games": P.games.rtp_table(), "history": P.games.rtp_history(), "two_person": cfg.two_person}

    @app.post("/api/backoffice/rtp")
    def bo_set_rtp(body: RtpIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        return P.bo_set_rtp(s["username"], body.game_id, body.rtp_bp)

    @app.get("/api/backoffice/approvals")
    def bo_approvals(authorization: str | None = Header(None)):
        staff_for(authorization, "finance")
        return P.staff.list_approvals()

    @app.post("/api/backoffice/approvals/{approval_id}")
    def bo_decide(approval_id: str, body: DecisionIn, authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        return P.bo_decide(s["username"], approval_id, body.approve, body.note)

    @app.get("/api/backoffice/audit")
    async def bo_audit(authorization: str | None = Header(None)):
        await locked(staff_for, authorization, "admin")
        return {"chain_ok": await run_in_threadpool(P.monitor.audit_now), "rows": await locked(P.staff.audit_rows, 300)}

    @app.post("/api/backoffice/rotate-seed")
    def bo_rotate(authorization: str | None = Header(None)):
        s = staff_for(authorization, "admin")
        return P.bo_rotate_seed(s["username"])

    @app.get("/api/backoffice/ledger")
    async def ledger_health(authorization: str | None = Header(None)):
        await locked(staff_for, authorization, "viewer")
        return await run_in_threadpool(P.monitor.ledger_now)

    @app.post("/api/backoffice/run-pipeline")
    def bo_pipeline(authorization: str | None = Header(None)):
        """Runs the full PySpark pipeline over everything played so far (needs Java; see README).
        It blocks all players while it runs, so do it when nobody is playing."""
        s = staff_for(authorization, "admin")
        from etl.common import get_spark, read_table
        from etl.run_pipeline import run_all

        P.staff.audit(s["username"], "run_pipeline", {})
        (P.lake / "landing").mkdir(parents=True, exist_ok=True)         # a casino without any event yet
        P.psp.export_settlement_files(P.lake)
        spark = get_spark("casino-ui-pipeline")
        spark.sparkContext.setLogLevel("ERROR")
        dq = run_all(spark, str(P.lake), str(Path(__file__).resolve().parent.parent / "config" / "jurisdictions.json"),
                     verbose=False, strict=False)
        full = {}

        def read(t: str, where: str = "true") -> list[dict]:
            """The first 200 rows that matter; `shown_of` says how many there are, so that nothing is hidden quietly (audit EV4-019)."""
            df = read_table(spark, str(P.lake), "gold", t).filter(where)          # copes with a report without rows
            full[t] = df.count()
            return [r.asDict() for r in df.limit(200).collect()]
        alerts = [r.asDict() for r in read_table(spark, str(P.lake), "gold", "aml_features").filter("aml_alert").collect()]
        new_cases = P.import_batch_alerts(alerts)
        out = {"dq": dq, "problems": [d for d in dq if not d["passed"]], "new_aml_cases": new_cases, "regulatory_daily": read("regulatory_daily"), "ggr_daily": read("ggr_daily"),
                "player_balances": read("player_balances"),
                "aml_alerts": alerts,
                "rg_alerts": read("rg_features", "rg_alert"),
                "recon_breaks": read("recon_psp_breaks")}
        return {**out, "shown_of": full}

    if legacy_api:
        @app.post("/players", status_code=201)
        def legacy_register(body: RegisterIn):
            return P.register(body.name, body.dob, body.country, body.jurisdiction)

        @app.get("/players/{player_id}")
        def legacy_get_player(player_id: str):
            p = P.players.get(player_id)
            p["balance"] = P.wallet.player_balance(player_id)
            return p

        @app.post("/players/{player_id}/deposit-limit")
        def legacy_limit(player_id: str, body: LimitIn):
            return P.players.set_deposit_limit(player_id, body.daily_deposit_limit)

        @app.post("/players/{player_id}/self-exclusion")
        def legacy_exclude(player_id: str, body: ExclusionIn):
            return P.players.self_exclude(player_id, body.days)

        @app.post("/payments/deposits", status_code=201)
        def legacy_deposit(body: DepositIn, idempotency_key: str = Header(...), x_geo_country: str = Header(...)):
            return P.payments.deposit(body.player_id, body.amount, body.card_token, x_geo_country, idempotency_key)

        @app.post("/payments/withdrawals", status_code=201)
        def legacy_withdraw(body: WithdrawalIn, idempotency_key: str = Header(...), x_geo_country: str = Header(...)):
            return P.payments.request_withdrawal(body.player_id, body.amount, x_geo_country, idempotency_key)

        @app.post("/backoffice/withdrawals/{payment_id}/review")
        def legacy_review(payment_id: str, body: ReviewIn, aml_override: bool = False):
            # simulator-only (refused in prod): `aml_override=true` plays the role of an admin releasing an AML-held payout (FM-007)
            return P.payments.review_withdrawal(payment_id, body.approve, aml_override=aml_override)

        @app.post("/games/dice/rounds", status_code=201)
        def legacy_dice(body: RoundIn, x_geo_country: str = Header(...)):
            return P.games.play(body.player_id, body.stake, body.target, x_geo_country, body.client_seed)

        @app.get("/backoffice/ledger/health")
        def legacy_ledger():
            return {"trial_balance": P.wallet.trial_balance(), "broken_chains": P.wallet.verify_chain()}

    return app


_app: FastAPI | None = None


def __getattr__(name: str):
    # Built lazily so importing this module (e.g. in tests) does not create ./demo-data.
    global _app
    if name == "app":
        if _app is None:
            _app = create_app(Platform(Path(os.environ.get("CASINO_DATA_DIR", "demo-data")), clock=RealClock(),
                                       config=Config.from_env()))
        return _app
    raise AttributeError(name)
