"""Independent parse of the disposition table in ROUND3_EVALUATOR_FINAL.md."""
import re, collections
rows = {}
for l in open("../ROUND3_EVALUATOR_FINAL.md"):
    m = re.match(r"\| ((?:EV3|TS3)-\d{3}) \|", l)
    if m and l.count("|") == 10:
        f = [x.strip() for x in l.strip().strip("|").split("|")]; assert f[0] not in rows; rows[f[0]] = dict(zip(("id", "title", "link", "ev", "ts", "status", "agree", "evd", "pre"), f))
print("rows", len(rows), "missing", [i for i in [f"EV3-{n:03d}" for n in range(1, 60)] + [f"TS3-{n:03d}" for n in range(1, 48)] if i not in rows])
S = ("HIGH", "MEDIUM", "LOW", "INFORMATIONAL"); cnt = lambda it, k: [collections.Counter(rows[i][k] for i in it).get(s, 0) for s in S]
E, T = [i for i in rows if i[0] == "E"], [i for i in rows if i[0] == "T"]
def links(i, kind):
    out = []; other = "TS3" if i[0] == "E" else "EV3"
    for part in rows[i]["link"].split(";"):
        part = part.strip()
        if part.startswith(kind + " "):
            cur = other
            for a, b in re.findall(r"(EV3|TS3)?-?(\d{3})", part): cur = a or cur; out.append((f"{cur}-{b}", "part" in part))
    return out
dup = {i: [x for x, _ in links(i, "dup")] for i in rows}; TD = [i for i in T if dup[i]]; dist = E + [i for i in T if i not in TD]
print("EV3", len(E), cnt(E, "ev")); print("TS3 (Evaluator's column)", len(T), cnt(T, "ev"), "| Tester's column", cnt(T, "ts")); print("TS3 marked dup", len(TD), "| distinct", len(dist), cnt(dist, "ev"))
print("severity differs:", [(i, rows[i]["ev"], rows[i]["ts"]) for i in rows if rows[i]["ev"] != rows[i]["ts"]])
print("dup links not mirrored:", [(i, x) for i in rows for x in dup[i] if i not in dup[x]]); print("dup pairs with different severity:", [(i, rows[i]["ev"], x, rows[x]["ev"]) for i in E for x in dup[i] if rows[i]["ev"] != rows[x]["ev"]])
print("one EV3 to many TS3 / one TS3 to many EV3:", {i: v for i, v in dup.items() if len(v) > 1}); print("'part' duplicates:", [(i, links(i, "dup")) for i in rows if any(p for _, p in links(i, "dup"))])
print("rel links to unknown ids:", [(i, x) for i in rows for x, _ in links(i, "rel") if x not in rows])
# my reading: a TS3 finding stays distinct when a part of it is in no EV3 finding
