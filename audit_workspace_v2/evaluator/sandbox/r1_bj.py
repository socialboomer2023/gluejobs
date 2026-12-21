import sys,random,math
sys.path.insert(0,'.')
from casino.table_games import Blackjack,hand_value
from casino.compliance import ComplianceError
bj=Blackjack(); rnd=random.Random(5)
def up(c): 
    r=c[0]; return 11 if r=='A' else 10 if r in 'TJQK' else int(r)
def decide(s):
    p=s['player']; v,soft=hand_value(p); u=up(s['dealer'][0]); two=len(p)==2
    if soft:
        if v>=19: return 'stand'
        if v==18: return ('double' if two and 3<=u<=6 else 'stand' if u<=8 else 'hit')
        if v==17: return 'double' if two and 3<=u<=6 else 'hit'
        if v in (15,16): return 'double' if two and 4<=u<=6 else 'hit'
        return 'double' if two and 5<=u<=6 else 'hit'
    if v>=17: return 'stand'
    if v>=13: return 'stand' if u<=6 else 'hit'
    if v==12: return 'stand' if 4<=u<=6 else 'hit'
    if v==11: return 'double' if two else 'hit'
    if v==10: return 'double' if two and u<=9 else 'hit'
    if v==9: return 'double' if two and 3<=u<=6 else 'hit'
    return 'hit'
N=300000; tot=0; sq=0
for i in range(N):
    seeds=("s%d"%rnd.randrange(10**9),"c",i)
    s,view,done,pay,extra=bj.start(100,{},seeds); staked=100
    while not done:
        a=decide(s)
        s,view,done,pay,extra=bj.act(s,a,{})
        staked+=extra
    r=pay-staked; tot+=r; sq+=r*r
m=tot/N; sd=math.sqrt(sq/N-m*m)/math.sqrt(N)
print("net per round",m,"+-",sd,"avg stake 100 -> RTP vs initial stake approx",1+m/100)
