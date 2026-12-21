import socket, json, time, sys, http.client
D=sys.argv[1]; ids=json.load(open(D+"/ids.json"))
def req(path,body,tok=None):
    c=http.client.HTTPConnection("127.0.0.1",8781,timeout=30); h={"Content-Type":"application/json"}
    if tok: h["Authorization"]="Bearer "+tok
    c.request("POST",path,json.dumps(body),h); r=c.getresponse(); return r.status,r.read().decode()
s,t=req("/api/staff/login",{"username":"admin1","password":"a-long-staff-password"}); print(s,t[:100]); tok=json.loads(t)["token"]
for pid,pay in ids:
    body=json.dumps({"approve":True})
    sk=socket.create_connection(("127.0.0.1",8781))
    sk.sendall((f"POST /api/backoffice/withdrawals/{pay}/review HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {tok}\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n{body}").encode())
    time.sleep(0.5); sk.close()
    t0=time.time(); s,t=req(f"/api/backoffice/withdrawals/{pay}/review",{"approve":False},tok); print(s,t[:60],round(time.time()-t0,2))
