"""EV-014 through the real HTTP stack: two concurrent approvals of one held withdrawal against uvicorn (global asyncio lock)."""
import sys, os, subprocess, time, json, threading, sqlite3, urllib.request
sys.path.insert(0, '.')
D = os.path.abspath("../results/live2"); port = 18766
from casino.platform import Platform, Config
P = Platform(D, config=Config(two_person=False))
P.staff.create_user("fin-live", "a-long-staff-password", "finance"); del P
srv = subprocess.Popen([sys.executable, "-m", "uvicorn", "casino.api:app", "--host", "127.0.0.1", "--port", str(port)], env={**os.environ, "CASINO_DATA_DIR": D}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
def call(method, path, body=None, tok=None):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=json.dumps(body).encode() if body is not None else None, method=method, headers={"content-type": "application/json", **({"Authorization": "Bearer " + tok} if tok else {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"{}")
try:
    for _ in range(50):
        try: call("GET", "/healthz"); break
        except Exception: time.sleep(0.2)
    fin = call("POST", "/api/staff/login", {"username": "fin-live", "password": "a-long-staff-password"})[1]["token"]
    doubles = 0; N = 20
    for i in range(N):
        s, r = call("POST", "/api/signup", {"username": f"live{i:03d}", "password": "correct-horse", "name": "L", "dob": "1990-01-01", "jurisdiction": "JUR-A"})
        tok = r["token"]
        call("POST", "/api/deposit", {"amount": 10000, "idempotency_key": f"d{i}"}, tok)
        s, w = call("POST", "/api/withdraw", {"amount": 5000, "idempotency_key": f"w{i}"}, tok)
        assert w["status"] == "held", w
        res = []
        bar = threading.Barrier(2)
        def go():
            bar.wait(); res.append(call("POST", f"/api/backoffice/withdrawals/{w['payment_id']}/review", {"approve": True}, fin)[0])
        ts = [threading.Thread(target=go) for _ in range(2)]; [t.start() for t in ts]; [t.join() for t in ts]
        c = sqlite3.connect(f"file:{D}/casino.db?mode=ro", uri=True)
        n = c.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal' AND merchant_ref=?", (w["payment_id"],)).fetchone()[0]
        doubles += n > 1
        if i < 3: print("statuses", sorted(res), "psp payouts", n)
    print(f"HTTP-level concurrent approvals: double PSP payouts {doubles}/{N}")
finally:
    srv.terminate(); srv.wait(10)
