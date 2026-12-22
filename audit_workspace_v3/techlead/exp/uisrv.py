import sys; from lib import *; import uvicorn; from casino.api import create_app
D,port,mode=sys.argv[1:4]; P=Platform(Path(D),clock=RealClock(),config=Config(sweeps_only=True,two_person=False,signups_per_hour=999)); P.staff.create_user("finui",SPW,"finance")
if mode=="fail": P.psp.charge=lambda *a:(_ for _ in ()).throw(TimeoutError())
if mode=="low": P.games.set_rtp("@slots",7500,"a","b")
uvicorn.run(create_app(P),host="127.0.0.1",port=int(port),log_level="warning")
