"""EV3-010 magnitude, own harness: real uvicorn, one attacker account, successful logins on N connections."""
import sys, time, threading, httpx, subprocess, tempfile; from pathlib import Path
port = 8655; srv = subprocess.Popen([sys.executable, str(Path(__file__).with_name("uiserver.py")), tempfile.mkdtemp(), str(port), "sweeps"], stderr=subprocess.DEVNULL); B = f"http://127.0.0.1:{port}"
try:
    for _ in range(200):
        try: httpx.get(B + "/healthz", trust_env=False); break
        except Exception: time.sleep(.1)
    c = httpx.Client(base_url=B, timeout=60, trust_env=False); PW = "correct-horse-1"
    su = lambda u: {"Authorization": "Bearer " + c.post("/api/signup", json={"username": u, "password": PW, "name": "A B", "dob": "1990-01-01", "state": "TX"}).json()["token"]}
    h = su("victim77"); su("attack77")
    def play(n):
        L = []
        for _ in range(n): t = time.perf_counter(); r = c.post("/api/play", headers=h, json={"game_id": "coin-flip", "stake": 100}); L.append((time.perf_counter() - t)*1000); assert r.status_code == 201
        L.sort(); return L[len(L)//2]
    t = time.perf_counter(); [c.post("/api/login", json={"username": "attack77", "password": PW}) for _ in range(10)]; print(f"one successful login: {(time.perf_counter()-t)*100:.0f} ms (sequential, holds the lock)")
    print(f"baseline median play {play(60):.1f} ms")
    for conns in (1, 5, 20):
        stop = False; cnt = {}
        def flood():
            cc = httpx.Client(base_url=B, timeout=60, trust_env=False)
            while not stop: s = cc.post("/api/login", json={"username": "attack77", "password": PW}).status_code; cnt[s] = cnt.get(s, 0) + 1
        ts = [threading.Thread(target=flood) for _ in range(conns)]; [x.start() for x in ts]; time.sleep(1); print(f"{conns:2} attacker connections: median play {play(15):.0f} ms, login answers {cnt}", flush=True); stop = True; [x.join() for x in ts]
finally: srv.terminate(); srv.wait()
