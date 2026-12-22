from common import *
sys.path.insert(0,str(SB/"tests"))
from test_slot_rtp_exact import exact, BLITZ
from casino.slots import SLOT_GAMES
r=sorted((exact(SLOT_GAMES[g]),g) for g in BLITZ)
for v,g in r: print(f"{g:22} {v*100:.2f}%")
