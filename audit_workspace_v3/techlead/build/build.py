import re,sys
from pathlib import Path
from collections import Counter,OrderedDict
B=Path(__file__).resolve().parent; W=B.parent; V=W.parent; sys.path.insert(0,str(B))
from decisions import D,CORR; from extra import EX,TL; from remed import FM,FM2
rows={}
for l in (V/"debate/CONSOLIDATED_FINDINGS_FOR_TECH_LEAD.md").read_text().splitlines():
    m=re.match(r"\| F(\d\d) \| ",l)
    if m:
        c=[x.strip() for x in l.strip().strip("|").split(" | ")]; assert len(c)==11,(m[1],len(c))
        rows[int(m[1])]=dict(ids=[i.strip() for i in c[1].split(",")],title=c[2],module=c[3],refs=c[4],E=c[5],T=c[6],ev=c[8],pre=c[9])
assert len(rows)==78
rep={}
for f in ("evaluator/AUDIT_REPORT_EVALUATOR.md","tester/TESTER_INDEPENDENT_FINDINGS.md"):
    t=(V/f).read_text()
    for m in re.finditer(r"^#{2,3} ((?:EV3|TS3)-\d{3})\b.*?$(.*?)(?=^#{2,3} |\Z)",t,re.S|re.M):
        d={a.strip().lower():b.strip() for a,b in re.findall(r"^- \*\*([^:*]+):\*\* (.*)$",m[2],re.M)}
        if d: rep[m[1]]=d
def fld(ids,*names):
    for i in ids:
        for n in names:
            for k,v in rep.get(i,{}).items():
                if k.startswith(n) and v not in("-","None.","None","None direct."): return v
    return "None stated."
S={"H":"HIGH","M":"MEDIUM","L":"LOW","I":"INFORMATIONAL"}
exp=lambda s:re.sub(r"\b([HMLI])\b",lambda m:S[m[1]],s)
REFFIX={61:"etl/jobs/gold_regulatory_report.py:26 (sum of active_players); etl/jobs/gold_ggr.py:18-19 (distinct players per game)",67:"etl/jobs/gold_rg_features.py:25-29 (stakes, net loss), 47-52 (markers); casino/sweeps.py:308-309 (purchase)",33:"tools/create_staff.py:37, 49; casino/staff.py:223-237 (audit); casino/platform.py:129-146 (_acquire_writer_lock)",15:"casino/sweeps.py:352-353 (_complete_purchase); config/jurisdictions.json:191; etl/jobs/gold_aml_features.py:13-14, 47-66",69:"casino/web/index.html (actRound, setBalance, coinSeg)",74:"casino/slots.py:233-264 (TitanGold)"}
items=[]
for n in range(1,79):
    r=rows[n]; dec,sev,cl,pr,ver,why,org,old=D[n]; ids=r["ids"]
    x=next((EX[i] for i in ids if i in EX and i not in rep),None)
    if x: _,desc,bus,fin,sec,leg,fix,_=x
    else:
        desc=fld(ids,"description"); bus=fld(ids,"business"); fin=fld(ids,"financial"); sec=fld(ids,"security"); leg=fld(ids,"legal"); fix=fld(ids,"recommended","suggested")
        assert desc!="None stated.",ids
    items.append(dict(g=n,ids=ids,title=r["title"],sev=sev,cl=cl,pr=pr,module=r["module"],refs=REFFIX.get(n,r["refs"]),desc=desc,ev=r["ev"],pre=r["pre"],E=exp(r["E"]),T=exp(r["T"]),dec=dec,why=why,bus=bus,fin=fin,sec=sec,leg=leg,fix=fix,ver=ver,org=org,old=old,corr=CORR.get(n),test="Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks."))
FIN={2:"No extra gain beyond F01 once the cost of the earlier wagering is counted."}
TEST={1:"Exact calculation of every package against the best return of every game and bet, including bets that cover all numbers; refuse a package setting that fails it.",
3:"Delete each signed record in turn and start the server and each staff tool: all must refuse to continue.",
5:"Back up, play, restore, play again: no outcome may repeat, and start-up must force a new seed.",
7:"Excluded, newly blocked, suspended and AML-held players each try to redeem; expected result agreed with counsel first.",
8:"Same person signs up with small changes to name, birth date and address, during and after an exclusion.",
10:"20 clients repeating correct logins for a minute while a player plays: shots stay under an agreed limit.",
11:"Full refund, partial refund, dispute won and lost, duplicate and out-of-order provider messages, coins already spent.",
12:"For every adjustable game, compare the shown prize with the paid prize at several settings.",
13:"Visitors from blocked and allowed states, VPN, missing location, moving during a session, with the chosen vendor.",
15:"Realistic buy, play and cash-out patterns must open a case and hold the payout.",
16:"Repeat all payment, identity and location tests against each vendor's test system.",
24:"Unknown and oversized options for every game are refused; stored bytes per round stay under a fixed limit."}
for z in items:
    if z["g"] in FIN: z["fin"]=FIN[z["g"]]
    if z["g"] in TEST: z["test"]=TEST[z["g"]]
for t in TL:
    i,title,sev,cl,pr,mod,refs,desc,ev,pre,bus,fin,sec,leg,fix,test,org,old=t
    items.append(dict(g=1000+int(i[-3:]),ids=[i],title=title,sev=sev,cl=cl,pr=pr,module=mod,refs=refs,desc=desc,ev=ev,pre=pre,E="Not raised",T="Not raised",dec="NEW" if i!="TL3-010" else "NEW; REQUEST ADDITIONAL TESTING",why="Missed by both agents."+(" Partly noted in round 3 as an argument, never as a finding." if i=="TL3-001" else ""),bus=bus,fin=fin,sec=sec,leg=leg,fix=fix,ver="EXECUTED by Tech Lead; not checked by anyone else" if i!="TL3-010" else "UNVERIFIED on Windows; files read only",org=org,old=old,corr=None,test=test))
O=["CRITICAL","HIGH","MEDIUM","LOW","INFORMATIONAL"]
items.sort(key=lambda z:(O.index(z["sev"]),z["g"]))
for k,z in enumerate(items,1): z["fm"]=f"FM3-{k:03d}"
G={**{f"F{z['g']:02d}":z["fm"] for z in items if z["g"]<1000},**{z["ids"][0]:z["fm"] for z in items if z["g"]>1000}}
link=lambda s:re.sub(r"\bF\d\d\b|\bTL3-\d{3}\b",lambda m:G[m[0]],s)
allids=[i for z in items for i in z["ids"] if not i.startswith("TL3")]
want=[f"EV3-{i:03d}" for i in range(1,60)]+[f"TS3-{i:03d}" for i in range(1,48)]
assert sorted(allids)==sorted(want) and len(set(allids))==106
cnt=Counter(z["sev"] for z in items); lc=[z for z in items if z["cl"]=="LC"]; dc=Counter(z["sev"] for z in items if z["cl"]=="D"); decs=Counter(z["dec"] for z in items); org=Counter(z["org"] for z in items)
if __name__=="__main__":
    print(len(items),dict(cnt),"LC",[z["fm"] for z in lc],"defects",dict(dc),dict(decs),dict(org)); [print(z["fm"],z["sev"],z["ids"],z["title"]) for z in items if z["sev"]=="HIGH" or z["g"]>1000]
