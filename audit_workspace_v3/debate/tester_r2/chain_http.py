"""The proposed CRITICAL chain, every player and staff step through HTTP, production-like settings, default throttles and limits.
time.monotonic (rate limits) and the platform clock are simulated together, so throttling is respected and counted."""
import sys, tempfile, collections, time as _t
from datetime import timedelta
from h import *
from casino import staff as S, security as SEC
class T: off = 0.0
real = _t.monotonic
SEC.time = type("t", (), {"monotonic": staticmethod(lambda: real() + T.off)})
P = Platform(Path(tempfile.mkdtemp()), config=Config(env="prod", sweeps_only=True, two_person=True, require_staff_mfa=True, allow_mock_psp=True, allow_mock_kyc=True, allow_no_geo=True))
t0 = P.clock.now(); calls = collections.Counter(); waits = collections.Counter()
def wait(s): T.off += s; P.clock.advance(seconds=s)
sec = {}
for u, r in (("fay", "finance"), ("ada", "admin")): P.staff.create_user(u, SP, r); sec[u] = P.staff.enroll_mfa(u)["secret"]
c = api(P)
def call(m, path, h=None, js=None):
    while True:
        r = c.request(m, path, headers=h or {}, json=js); calls[path.split("/api/")[1].split("/")[0] + ":" + path.rsplit("/", 1)[-1][:10] if "review" in path else path] += 1
        if r.status_code == 429 and r.json()["error"] == "too_many_requests": waits[path] += 1; wait(20); continue
        return r
def staff_h(u): wait(31); r = call("POST", "/api/staff/login", None, {"username": u, "password": SP, "otp": S.totp(sec[u], int(P.clock.now().timestamp()//30))}); assert r.status_code == 200, r.text; return {"Authorization": "Bearer " + r.json()["token"]}
N = 20; acc = []
for i in range(N):
    r = call("POST", "/api/signup", None, {"username": f"smith{i}", "password": PW, "name": "John Smith", "dob": "1985-03-03", "state": "TX"}); assert r.status_code == 201, r.text; acc.append({"Authorization": "Bearer " + r.json()["token"]})
print("21st sign-up from the same address within the hour:", c.post("/api/signup", json={"username": "smithx", "password": PW, "name": "John Smith", "dob": "1985-03-03", "state": "TX"}).status_code)
for k_ in range(50):
    for i, h in enumerate(acc): r = call("POST", "/api/store/purchase", h, {"package_id": "p9999", "idempotency_key": f"b{k_}"}); assert r.status_code == 201, r.text
n51 = call("POST", "/api/store/purchase", acc[0], {"package_id": "p9999", "idempotency_key": "b51"}); print("51st package:", n51.status_code, n51.json()["error"])
rounds = 0
for h in acc:
    while True:
        pt = call("GET", "/api/me", h).json()["sweeps"]
        if pt["playthrough"]["met"]: break
        st = min(100_00, max(2_00, pt["playthrough"]["remaining"] + pt["playthrough"]["remaining"] % 2)); r = call("POST", "/api/play", h, {"game_id": "roulette", "stake": st, "coin": "SC", "params": {"bets": [{"type": "red", "amount": st//2}, {"type": "black", "amount": st//2}]}}); assert r.status_code == 201, r.text; rounds += 1
req = [call("POST", "/api/redeem", h, {"amount": call("GET", "/api/me", h).json()["sweeps"]["balances"]["sc_redeemable"], "idempotency_key": "r"}) for h in acc]; print("redeem status:", collections.Counter((r.status_code, r.json()["status"]) for r in req)); el = P.clock.now() - t0
F = staff_h("fay"); q = call("GET", "/api/backoffice/redemptions", F).json(); print("review queue:", len(q), "rows, columns", sorted(q[0])); print("amounts $", sorted(x["amount"]/100 for x in q)[::19])
prof = call("GET", f"/api/backoffice/players/{q[0]['player_id']}", F).json(); print("player page: name", prof["name"], prof["dob"], "| deposits", prof["deposits"], "| ledger rows", len(prof["ledger"]), "| rounds", prof["rounds"], "staked", prof["stakes"]/100, "paid", prof["payouts"]/100, "| SC played", prof["sweeps"]["vip"]["sc_played"]/100, "| cases", prof["open_aml_cases"])
ls = call("GET", "/api/backoffice/players?q=john smith", F).json(); print("player search 'john smith':", len(ls), "rows with the same name"); s0 = call("GET", "/api/backoffice/summary", F).json()["sweeps"]; print("Prizes tab: sales $", s0["purchases_usd"]/100, "purchases", s0["purchases_n"], "waiting", s0["redemptions_open"], "$", s0["redemptions_open_usd"]/100)
P.monitor.run_once(); print("monitor alerts before approval:", [(a["severity"], a["title"]) for a in P.monitor.state["alerts"]])
res = [call("POST", f"/api/backoffice/redemptions/{x['redemption_id']}/review", F, {"approve": True}).json() for x in q]; print("approvals by ONE finance user:", collections.Counter(r["status"] for r in res)); P.monitor.run_once(); print("alerts after:", [a["title"] for a in P.monitor.state["alerts"]])
inn = P.conn.execute("SELECT SUM(amount) FROM psp_ledger WHERE direction='deposit'").fetchone()[0]; out = P.conn.execute("SELECT SUM(amount) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0]
print(f"PSP in ${inn/100:,.2f}  PSP out ${out/100:,.2f}  difference ${(out-inn)/100:,.2f}  AML cases {P.conn.execute('SELECT COUNT(*) FROM aml_cases').fetchone()[0]}"); print("roulette rounds", rounds, "| simulated time until requests:", el, "| throttle waits", dict(waits)); print("ledger:", P.wallet.trial_balance(), P.wallet.verify_chain())
psp = P.psp; print("PSP-side facts nobody records: card/token per purchase stored?", any("token" in r[1] or "card" in r[1] for t in ("sweeps_purchases", "payment_attempts") for r in P.conn.execute(f"PRAGMA table_info({t})")), "| sign-up address stored?", any("ip" == r[1] or "addr" in r[1] for t in ("players", "users", "sweeps_players", "sessions") for r in P.conn.execute(f"PRAGMA table_info({t})")))
