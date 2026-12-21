from fastapi.testclient import TestClient
from casino.api import create_app
from audit_tests.test_probe1 import mk, reg
from audit_tests.test_probe2 import staffH

def test_matrix(tmp_path):
    P = mk(tmp_path, two=True); P.config.two_person=True
    app = create_app(P); c = TestClient(app, raise_server_exceptions=False)
    pid = reg(P, "Joe Bloggs"); P.auth.create_user("joe1","longenoughpw1",pid)
    ptok = {"Authorization":"Bearer "+P.auth.login("joe1","longenoughpw1")}
    H = {r: staffH(P, r, "s-"+r) for r in ("viewer","support","finance","admin")}
    H["none"]={}; H["player"]=ptok
    eps = [("GET","/api/backoffice/summary",None),("GET","/api/backoffice/health",None),("GET","/api/backoffice/players",None),
      ("GET",f"/api/backoffice/players/{pid}",None),("POST",f"/api/backoffice/players/{pid}/suspend",{"suspend":True,"reason":"abc"}),
      ("POST","/api/backoffice/credit",{"player":pid,"amount":100,"reason":"abc"}),("GET","/api/backoffice/sweeps/settings",None),
      ("POST","/api/backoffice/sweeps/settings",{"key":"age_min","value":18}),("GET","/api/backoffice/redemptions",None),
      ("GET","/api/backoffice/amoe",None),("GET","/api/backoffice/stuck-payments",None),("POST","/api/backoffice/stuck-payments/resolve",{"kind":"payment","id":"x"*8}),
      ("GET","/api/backoffice/rtp",None),("POST","/api/backoffice/rtp",{"game_id":"@slots","rtp_bp":9000}),("GET","/api/backoffice/approvals",None),
      ("GET","/api/backoffice/audit",None),("POST","/api/backoffice/rotate-seed",None),("GET","/api/backoffice/ledger",None),("POST","/api/backoffice/run-pipeline",None)]
    expect = {"summary":"viewer","health":"viewer","players":"viewer","suspend":"support","credit":"finance","settings":"viewer","redemptions":"finance",
      "amoe":"support","stuck-payments":"finance","resolve":"admin","rtp":"viewer","approvals":"finance","audit":"admin","rotate-seed":"admin","ledger":"viewer","run-pipeline":"admin"}
    for m,u,b in eps:
        row=[]
        for role in ("none","player","viewer","support","finance","admin"):
            if u.endswith("run-pipeline") and role=="admin": row.append("skip"); continue
            if u.endswith("rotate-seed") and role=="admin": row.append("skip"); continue
            r = c.request(m,u,json=b,headers=H[role]); row.append(r.status_code)
        print(m,u.replace(pid,"{pid}"),row)
    # player-token on staff; staff-token on player endpoints
    print("staff tok on /api/me:", c.get("/api/me", headers=H["admin"]).status_code)
