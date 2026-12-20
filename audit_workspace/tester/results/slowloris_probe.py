"""Local-only probe: does one slow, unauthenticated request body stall every other request (global asyncio lock held while body is read)?
Targets ONLY 127.0.0.1 uvicorn started by the tester on a throwaway data dir."""
import socket, time, sys, urllib.request, threading
port = int(sys.argv[1])
def get_health(timeout):
    t0 = time.perf_counter()
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=timeout).read()
        return time.perf_counter() - t0
    except Exception as e:
        return f"FAIL after {time.perf_counter()-t0:.1f}s: {type(e).__name__}"
print("baseline /healthz:", get_health(5))
s = socket.create_connection(("127.0.0.1", port))
s.sendall(b"POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{\"user")
time.sleep(1.0)
print("while ONE half-sent POST is open: /healthz ->", get_health(8))
s.close()
time.sleep(1.0)
print("after closing the half-open request:", get_health(5))
