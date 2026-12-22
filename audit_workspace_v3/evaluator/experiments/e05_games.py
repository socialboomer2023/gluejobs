from common import *
from casino.games import *; from casino.slots import SLOT_GAMES
H("E9 RTP setting 75%: published paytable vs amounts really paid")
from casino.slots import slot_specs
P=plat(); pid=sw(P); [P.games.set_rtp("@slots",7500,"adm")]
sp=slot_specs()["neon-sevens"]; shown=0
for i in range(400):
    r=P.games.play_game(pid,"neon-sevens",2000,{},"US",coin="GC")
    for w in r["outcome"]["spins"][0]["wins"]:
        lb=2000/len(sp["lines"]); pub=sp["paytable"][w["symbol"]][w["count"]]*lb
        if shown<3: print(f"line win {w['count']}x{w['symbol']}: paytable shows {pub/100:.2f}, credited {w['amount']/100:.4f} (ratio {w['amount']/pub:.4f})"); shown+=1
from fastapi.testclient import TestClient; from casino.api import create_app
c=TestClient(create_app(P)); j=c.get("/api/config").json(); print("config paytable unchanged:",j["slots"]["neon-sevens"]["paytable"]["R"],"shooter_rtp",j["shooter_rtp"],"any rtp disclosure key:",[k for k in j if "rtp" in k])
P.games.set_rtp("reef-blaster",7500,"adm"); r=P.games.play_game(pid,"reef-blaster",100,{"target":"clownfish"},"US",coin="GC"); print("reef chance at 75%:",r["outcome"]["chance"],"(at 96% it is 0.48)")
s=P.games.play_game(pid,"gilded-scratch",10000,{},"US",coin="GC"); 
for i in range(300):
    s=P.games.play_game(pid,"gilded-scratch",10000,{},"US",coin="GC")
    if s["payout"]: print("scratch: outcome/UI multiplier",s["outcome"]["multiplier"],"stake 100.00 paid",s["payout"]/100); break
H("E16a mines round with a cash-out value is forfeited after 24 h")
P=plat(); pid=sw(P)
for k in range(40):
    r=P.games.play_game(pid,"gem-mines",10_000,{"mines":10},"US",coin="GC"); ok=True
    st=json.loads(P.conn.execute("SELECT state FROM open_rounds WHERE round_id=?",(r["round_id"],)).fetchone()[0]); safe=[x for x in range(25) if x not in st["mines"]][:5]
    for cc in safe: r=P.games.act(pid,r["round_id"],"reveal",{"cell":cc},"US")
    break
print("open, multiplier",r["outcome"]["multiplier"],"cash-out value",100*r["outcome"]["multiplier"]); P.clock.advance(hours=25); b=P.coins.balance(pid,"GC"); q=sw(P,"Other"); P.games.play_game(q,"gem-mines",100,{"mines":3},"US",coin="GC"); print("after 25h and ANOTHER player's deal: paid",P.coins.balance(pid,"GC")-b, P.conn.execute("SELECT payout,outcome FROM game_rounds WHERE player_id=?",(pid,)).fetchone()[:])
H("E16b suspended mid-round: cannot finish, then forfeited"); 
P=plat(); pid=sw(P); r=P.games.play_game(pid,"video-poker",100,{},"US",coin="GC"); P.players.set_suspended(pid,"check"); print(tryit(P.games.act,pid,r["round_id"],"draw",{"holds":[True]*5},"US"))
H("E17b double offered but refused above half the maximum stake")
P=plat(); 
for i in range(60):
    pid=sw(P,f"D{i}"); r=P.games.play_game(pid,"blackjack",30_000,{},"US",coin="GC")
    if r["status"]=="open": print("actions offered:",r["outcome"]["actions"],"->",tryit(P.games.act,pid,r["round_id"],"double",{},"US")); break
H("E46 restore from backup re-opens the same random stream")
import shutil
p=d(); P=plat(p); pid=sw(P); [P.games.play_game(pid,"roulette",100,{"bets":[{"type":"red","amount":100}]},"US",coin="SC") for _ in range(1)]
import sqlite3; bk=sqlite3.connect(p/"bk.db"); P.conn.backup(bk); bk.close()
P.wallet.atomic
seen=[P.games.play_game(pid,"roulette",100,{"bets":[{"type":"red","amount":100}]},"US",client_seed="mine",coin="GC")["outcome"]["number"] for _ in range(12)]
P.conn.close(); [f.unlink() for f in p.glob("casino.db*")]; (p/"bk.db").rename(p/"casino.db"); P2=plat(p)
wins=[]; b0=P2.coins.balance(pid,"SC")
now=[]
for n in seen:
    r=P2.games.play_game(pid,"roulette",100,{"bets":[{"type":"straight","value":n,"amount":100}]},"US",client_seed="mine",coin="SC"); now.append(r["outcome"]["number"])
print("seen before restore:",seen); print("after restore      :",now); print("SC balance",b0,"->",P2.coins.balance(pid,"SC"),"| chain ok",P2.wallet.verify_chain()==[])
ids=[json.loads(l)["event_id"] for f in (p/"lake").rglob("*.jsonl") for l in open(f)]; print("event ids written",len(ids),"distinct",len(set(ids)))
H("E20 Grand pool: off-ledger and cap handling")
P=plat(); print("jackpot account in ledger:",[r[0] for r in P.conn.execute("SELECT account_id FROM accounts WHERE account_id LIKE '%jack%'")]); 
from casino.games import _JackpotCtx
P.conn.execute("INSERT INTO jackpots (game_id,pool) VALUES ('olympus-gold@SC',?)",(30_000_000,))
ctx=_JackpotCtx(P.conn,"@SC"); ctx.jackpot_add("olympus-gold",0,500_000); ctx.jackpot_reset("olympus-gold",500_000,30_000_000); o={}; print("pool 300,000.00 won at full stake; player credited",P.games._cap_payout(P.jurisdictions["US-SWEEPS"],30_000_000,o)/100,"pool afterwards",ctx.changes)
print("grep max win in UI:", "max win" in (SB/"casino/web/index.html").read_text().lower(), "200x cap" in (SB/"casino/web/index.html").read_text().lower())
H("pairs side bet exact RTP (6 decks)"); print((5*26+6*13+12*7)/311)
H("idempotent replay ignores params"); P=plat(); pid=sw(P); a=P.games.play_game(pid,"coin-flip",100,{"pick":"heads"},"US",coin="GC",round_id=f"{pid}:k"); b=P.games.play_game(pid,"coin-flip",100,{"pick":"tails"},"US",coin="GC",round_id=f"{pid}:k"); print(a["outcome"],b["outcome"],b.get("replayed")); b=P.games.play_game(pid,"coin-flip",100,{"pick":"heads"},"US",coin="SC",round_id=f"{pid}:k"); print("asked for SC, got",b["coin"])
