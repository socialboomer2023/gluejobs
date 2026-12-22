from table import *
b=open("body.md").read(); L=lambda n,d:f"| {n} | "+" | ".join(str(d[S[x]]) for x in S)+" |"
tot="\n".join([L("EV3 (59)",info["ev"]),L("TS3 (47)",info["ts"]),L(f"Distinct findings ({info['dist'][0]})",info["dist"][1])])
b=b.replace("{TABLE}","\n".join(out)).replace("{ROWS}",str(info["rows"])).replace("{TOT}",tot).replace("{DUPS}",str(info["dups"]))
open("../ROUND3_EVALUATOR_FINAL.md","w").write(b)
