from common import *
H("/api/act has no idempotency: a retried 'hit' draws twice")
P=plat(); 
for i in range(200):
    pid=sw(P,f"X{i}"); r=P.games.play_game(pid,"blackjack",100,{},"US",coin="GC")
    if r["status"]!="open" or r["outcome"]["player_total"]>8: continue
    a=P.games.act(pid,r["round_id"],"hit",{},"US"); b=P.games.act(pid,r["round_id"],"hit",{},"US"); print(len(r["outcome"]["player"]),len(a["outcome"]["player"]),len(b["outcome"]["player"])); break
H("monitor: which games have a two-sided return check"); from casino.monitor import EXPECTED_RTP,SHOOTERS; from casino.games import GAMES; print(len(EXPECTED_RTP)+len(SHOOTERS),"of",len(GAMES))
