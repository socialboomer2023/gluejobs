import sys; from common import *; import uvicorn; from casino.api import create_app
P=Platform(d(),clock=RealClock(),config=Config(two_person=False,signups_per_hour=999)); P.staff.create_user("finuser","a-long-staff-password","finance"); uvicorn.run(create_app(P),host="127.0.0.1",port=int(sys.argv[1]),log_level="critical")
