import os,sys; from common import *; import uvicorn; from casino.api import create_app
p=Path(sys.argv[1]); P=Platform(p,clock=RealClock(),config=Config(two_person=False,signups_per_hour=10**6,plays_per_minute=10**6,single_writer=True)); uvicorn.run(create_app(P),host="127.0.0.1",port=int(sys.argv[2]),log_level="critical")
