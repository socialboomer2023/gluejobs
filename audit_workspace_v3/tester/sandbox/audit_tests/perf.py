"""Cost of back-office reads under the global request lock as the ledger grows. python perf.py <rounds>"""
import sys, time, tempfile
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent.parent), str(Path(__file__).resolve().parent)]
from h import *
P = plat(tempfile.mkdtemp()); c = api(P); _, h, pid = signup(c); A = staff(P); P.admin_credit(pid, 10**8, "perf"); N = int(sys.argv[1]); P.bus.publish = lambda *a, **k: None
def tm(path, hd): t = time.perf_counter(); r = c.get(path, headers=hd); assert r.status_code == 200, r.text[:200]; return (time.perf_counter()-t)*1000
done = 0
for target in (N//4, N):
    P.conn.execute("PRAGMA synchronous=OFF")
    while done < target: P.games.play_game(pid, "coin-flip", 100, {}, "US", coin="GC"); done += 1
    P.monitor._last_chain_check = 0
    print(f"rounds {done} postings {P.conn.execute('SELECT COUNT(*) FROM postings').fetchone()[0]}:", {p: f"{tm(p, A):.0f} ms" for p in ("/api/backoffice/summary", "/api/backoffice/health?fresh=true", "/api/backoffice/ledger", "/api/backoffice/audit")}, "config", f"{tm('/api/config', {}):.0f} ms", flush=True)
