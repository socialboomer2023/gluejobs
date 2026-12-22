"""Browser smoke test: the original lag symptom (hold-to-fire, then let go) and the staff back office.

    pip install playwright && playwright install chromium        (or set CHROME_PATH to an installed Chrome)
    python tools/browser_smoke.py --url http://127.0.0.1:8000 --staff-user ann --staff-pass '...' \
        --second-staff-user ben --second-staff-pass '...' [--geo AA --geo-header CF-IPCountry]

Needs a running server with two admin accounts (RTP changes need a second admin). It creates one throw-away
player, fires continuously for --hold seconds, releases, and checks that results stop within a couple of
seconds and the shown balance equals the server balance. Then it signs in to /backoffice and exercises it.
Screenshots go to ./smoke-results.
"""
import argparse
import asyncio
import os
import random
import string
import time

from playwright.async_api import async_playwright

OUT = "smoke-results"
R = []


def chk(name, ok, detail=""):
    R.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f" | {detail}"), flush=True)


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--hold", type=int, default=20)
    ap.add_argument("--geo"); ap.add_argument("--geo-header", default="CF-IPCountry")
    ap.add_argument("--staff-user", required=True); ap.add_argument("--staff-pass", required=True)
    ap.add_argument("--second-staff-user"); ap.add_argument("--second-staff-pass")
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    hdr = {a.geo_header: a.geo} if a.geo else {}
    tag = "".join(random.choices(string.ascii_lowercase, k=6))
    async with async_playwright() as p:
        kw = {"executable_path": os.environ["CHROME_PATH"]} if os.environ.get("CHROME_PATH") else {}
        b = await p.chromium.launch(args=["--no-sandbox"], **kw)
        errors = []

        async def newpage(w=1500, h=950):
            ctx = await b.new_context(viewport={"width": w, "height": h}, extra_http_headers=hdr)
            pg = await ctx.new_page()
            pg.on("pageerror", lambda e: errors.append("PAGEERR " + str(e)))
            pg.on("console", lambda m: errors.append(m.text) if m.type == "error" and "status of 4" not in m.text else None)
            pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
            return pg

        # ------------------------------------------------ player: hold-to-fire then release
        pg = await newpage()
        await pg.goto(a.url + "/"); await pg.wait_for_selector("#appView:not(.hidden)")
        notice = await pg.evaluate("$('notice') ? $('notice').textContent : ''")
        chk("no back-office tab or location dropdown on the player site", await pg.evaluate("!document.querySelector('[data-view=bo]') && !document.getElementById('geo')"))
        r = await pg.evaluate("""(u) => api('/api/signup', {method:'POST', body:{username:u, password:'correct-horse', name:'Smoke '+u, accepted_terms:CFG.terms_version, dob:'1990-01-01', jurisdiction:'JUR-A'}})""", f"smoke-{tag}")
        await pg.evaluate("t => localStorage.setItem('casino_token', t)", r["token"])
        await pg.reload(); await pg.wait_for_selector("#appView:not(.hidden)"); await pg.wait_for_timeout(800)
        await pg.evaluate("api('/api/deposit',{method:'POST',body:{amount:100000,idempotency_key:uuid()}})"); await pg.evaluate("refreshMe(false)")
        await pg.evaluate("openGame('reef-blaster')"); await pg.wait_for_selector("#reefCv"); await pg.wait_for_timeout(1500)
        plays, pending, lat = [], {}, []
        pg.on("request", lambda rq: pending.__setitem__(rq, time.time()) if rq.url.endswith("/api/play") and rq.method == "POST" else None)
        def on_resp(resp):
            rq = resp.request
            if rq in pending:
                plays.append(time.time()); lat.append((time.time() - pending.pop(rq)) * 1000)
        pg.on("response", on_resp)
        box = await pg.locator("#reefCv").bounding_box()
        await pg.mouse.move(box["x"] + box["width"] * .5, box["y"] + box["height"] * .3)
        await pg.mouse.down()
        t0 = time.time()
        while time.time() - t0 < a.hold:                       # sweep the aim around while holding, like a real player
            await pg.mouse.move(box["x"] + box["width"] * random.uniform(.15, .85), box["y"] + box["height"] * random.uniform(.15, .55))
            await pg.wait_for_timeout(400)
        await pg.screenshot(path=f"{OUT}/1-firing.png")
        await pg.mouse.up(); t_release = time.time()
        # Results may keep arriving while bullets already on screen are still flying (about 3 s) -- that is the
        # animation, not lag. What must be true: every request is answered fast, and once the last bullet has
        # landed nothing is left waiting.
        quiet = None
        for _ in range(240):
            await pg.wait_for_timeout(250)
            if await pg.evaluate("GAMEDEF[GAME].bullets.length === 0 && GAMEDEF[GAME].inflight === 0"):
                quiet = time.time() - t_release; break
        await pg.wait_for_timeout(1500)
        late = [t for t in plays if t > t_release + (quiet or 0) + 0.5]
        lat.sort()
        chk(f"shots fired while holding: {len([t for t in plays if t <= t_release])}", len(plays) > 20)
        chk(f"every shot answered fast (avg {sum(lat)/len(lat):.0f} ms, p95 {lat[int(len(lat)*.95)]:.0f} ms, max {lat[-1]:.0f} ms)", lat[int(len(lat)*.95)] < 500 and lat[-1] < 2000, lat[-3:])
        chk(f"everything settled {quiet:.1f}s after release (bullets landed, nothing queued)" if quiet is not None else "everything settled after release", quiet is not None and quiet < 12, quiet)
        chk("no result pops up after things have settled", not late, len(late))
        server = (await pg.evaluate("api('/api/me')"))["balance"]
        shown = await pg.evaluate("Math.round(Number($('balance').textContent.replace(/[^0-9.\\-]/g,''))*100)")
        chk(f"shown balance equals server balance ({shown} vs {server})", shown == server, (shown, server))
        await pg.screenshot(path=f"{OUT}/2-after-release.png")
        info = await pg.evaluate("api('/api/history')")
        chk("history lists the shots", len(info) >= 10)
        rtp_card = await pg.evaluate("RTPS['reef-blaster']")
        print("   Reef Blaster RTP shown on the card:", rtp_card, "| notice:", notice)

        # ------------------------------------------------ staff back office
        sp = await newpage(1400, 900)
        await sp.goto(a.url + "/backoffice")
        await sp.wait_for_selector("#login:not(.hidden)")
        await sp.fill("#lu", "nobody"); await sp.fill("#lp", "wrong-password-1"); await sp.click("#lgo"); await sp.wait_for_timeout(600)
        chk("wrong staff password is refused", "wrong" in (await sp.text_content("#lmsg") or "").lower())
        await sp.fill("#lu", a.staff_user); await sp.fill("#lp", a.staff_pass); await sp.click("#lgo")
        await sp.wait_for_selector("#app:not(.hidden)"); await sp.wait_for_selector("text=Live (last 5 minutes)")
        chk("overview shows live health", await sp.locator("text=Ledger integrity").count() == 1)
        await sp.screenshot(path=f"{OUT}/3-overview.png", full_page=True)
        await sp.click("#tabs button[data-t=money]"); await sp.wait_for_selector("text=Return by game")
        chk("money tab lists reef-blaster rounds", await sp.locator("td:text-is('reef-blaster')").count() >= 1)
        await sp.screenshot(path=f"{OUT}/4-money.png", full_page=True)
        await sp.click("#tabs button[data-t=players]"); await sp.fill("#pq", f"smoke-{tag}"); await sp.click("#pgo"); await sp.wait_for_timeout(700)
        await sp.click("a.lnk:text-is('open')"); await sp.wait_for_selector("text=Ledger (last 50)")
        chk("player page shows balance and ledger", await sp.locator("text=Recent rounds").count() == 1)
        await sp.screenshot(path=f"{OUT}/5-player.png", full_page=True)
        # RTP: request, second admin approves
        await sp.click("#tabs button[data-t=rtp]"); await sp.wait_for_selector("#rtp-reef-blaster")
        await sp.fill("#rtp-reef-blaster", "74.99"); await sp.click("#main button >> nth=0"); await sp.wait_for_timeout(500)
        chk("RTP below 75% is refused", "75" in (await sp.text_content("#rmsg") or ""))
        await sp.fill("#rtp-reef-blaster", "97"); await sp.click("#main button >> nth=0"); await sp.wait_for_timeout(500)
        chk("RTP above 96% is refused", "96" in (await sp.text_content("#rmsg") or ""))
        await sp.fill("#rtp-reef-blaster", "85.5"); await sp.click("#main button >> nth=0"); await sp.wait_for_timeout(900)
        txt = await sp.text_content("#rmsg") or ""
        needs_second = "second admin" in txt
        chk("RTP change accepted (pending a second admin, or applied)", needs_second or "Saved" in txt, txt)
        await sp.screenshot(path=f"{OUT}/6-rtp.png", full_page=True)
        if needs_second and a.second_staff_user:
            s2 = await newpage(1400, 900); await s2.goto(a.url + "/backoffice"); await s2.wait_for_selector("#login:not(.hidden)")
            await s2.fill("#lu", a.second_staff_user); await s2.fill("#lp", a.second_staff_pass); await s2.click("#lgo"); await s2.wait_for_selector("#app:not(.hidden)")
            await s2.click("#tabs button[data-t=approvals]"); await s2.wait_for_selector("text=Waiting for a second person")
            await s2.click("button:text-is('Approve')"); await s2.wait_for_timeout(900)
            await sp.click("#tabs button[data-t=rtp]"); await sp.wait_for_timeout(700)
            await sp.screenshot(path=f"{OUT}/7-rtp-applied.png", full_page=True)
            cfg = await pg.evaluate("api('/api/config')")
            chk("player site now shows the new RTP", abs(cfg["shooter_rtp"]["reef-blaster"] - 85.5) < 1e-9, cfg["shooter_rtp"])
            r2 = await pg.evaluate("api('/api/play',{method:'POST',body:{game_id:'reef-blaster',stake:100,params:{target:'clownfish'}}})")
            chk("next shot is played at 85.50% (chance 0.4275)", r2["outcome"]["rtp_bp"] == 8550 and r2["outcome"]["chance"] == 0.4275, r2["outcome"])
        await sp.click("#tabs button[data-t=audit]"); await sp.wait_for_selector("text=Staff audit log"); await sp.wait_for_timeout(400)
        chk("audit log chain intact", await sp.locator("text=chain intact").count() >= 1)
        await sp.screenshot(path=f"{OUT}/8-audit.png", full_page=True)
        chk("no browser errors", not errors, errors[:5])
        await b.close()
    print(f"\n{sum(R)}/{len(R)} checks passed")
    raise SystemExit(0 if all(R) else 1)


if __name__ == "__main__":
    asyncio.run(main())
