from common import *
import time
H("E29 integrity checks run inside requests under the global lock: cost vs history")
P=plat(); pid=sw(P); P.staff.create_user("vvv","a-long-staff-password","viewer")
from fastapi.testclient import TestClient; from casino.api import create_app
c=TestClient(create_app(P)); 
P.bus.publish=lambda *a,**k:None; tot=0
for target in (20_000,60_000):
    while tot<target: 
        try: P.games.play_game(pid,"dice-over-under",100,{"target":50},"US",coin="GC"); tot+=1
        except ComplianceError as e: print(e); break
    v={"Authorization":"Bearer "+P.staff.login("vvv","a-long-staff-password")["token"]}
    t=time.perf_counter(); r=c.get("/api/backoffice/ledger",headers=v); a=time.perf_counter()-t; t=time.perf_counter(); c.get("/api/backoffice/health?fresh=true",headers=v); b=time.perf_counter()-t
    t=time.perf_counter(); P.games.play_game(pid,"dice-over-under",100,{"target":50},"US",coin="GC"); e=time.perf_counter()-t
    print(f"{tot} rounds, {P.conn.execute('SELECT COUNT(*) FROM postings').fetchone()[0]} postings: GET ledger {a*1000:.0f} ms, health(fresh) {b*1000:.0f} ms, one play {e*1000:.1f} ms")
