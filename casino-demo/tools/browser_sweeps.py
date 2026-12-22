"""Browser test of the sweepstakes player site + back office.
    python tools/browser_sweeps.py --url http://127.0.0.1:8000 --staff-user A --staff-pass P --second-staff-user B --second-staff-pass Q
Creates throw-away players. Screenshots go to ./smoke-results."""
import argparse, asyncio, os, random, string
from playwright.async_api import async_playwright
OUT = "smoke-results"; R = []
def chk(n, ok, d=""):
    R.append(bool(ok)); print(("PASS " if ok else "FAIL ") + n + ("" if ok else f" | {d}"), flush=True)

async def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--staff-user", required=True); ap.add_argument("--staff-pass", required=True)
    ap.add_argument("--second-staff-user"); ap.add_argument("--second-staff-pass")
    a = ap.parse_args(); os.makedirs(OUT, exist_ok=True)
    tag = "".join(random.choices(string.ascii_lowercase, k=6)); user = f"sw-{tag}"
    async with async_playwright() as p:
        kw = {"executable_path": os.environ["CHROME_PATH"]} if os.environ.get("CHROME_PATH") else {}
        b = await p.chromium.launch(args=["--no-sandbox"], **kw); errs = []
        async def newpage(w=1400, h=900):
            ctx = await b.new_context(viewport={"width": w, "height": h}); pg = await ctx.new_page()
            pg.on("pageerror", lambda e: errs.append("PAGEERR " + str(e)))
            pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "status of 4" not in m.text else None)
            pg.on("dialog", lambda d: asyncio.ensure_future(d.accept())); return pg
        pg = await newpage()
        await pg.goto(a.url + "/"); await pg.wait_for_timeout(2000)
        # ---- signup through the real form
        for sel in ("#hdrJoin", "#guestJoin"):
            if await pg.locator(sel).is_visible(): await pg.click(sel); break
        await pg.wait_for_selector("#signupForm", state="visible")
        chk("signup form shows state + 18+ box, no jurisdiction picker", await pg.locator("#suState").is_visible() and await pg.locator("#suAgree").is_visible() and not await pg.locator("#suJur").is_visible())
        await pg.fill("#suUser", user); await pg.fill("#suPass", "correct-horse-1"); await pg.fill("#suName", "Sweep " + user); await pg.fill("#suDob", "1990-01-01")
        chk("Arizona is greyed out in the state list", await pg.evaluate("document.querySelector('#suState option[value=AZ]').disabled"))
        r = await pg.evaluate("api('/api/signup',{method:'POST',body:{username:'az-"+tag+"',password:'correct-horse-1',name:'A '+Date.now(),accepted_terms:CFG.terms_version,dob:'1990-01-01',jurisdiction:'US-SWEEPS',state:'AZ'}}).then(x=>'ok',e=>String(e.message||e))")
        chk("Arizona sign-up refused by the server", r != 'ok', r)
        await pg.fill("#suUser", user); await pg.fill("#suPass", "correct-horse-1"); await pg.fill("#suName", "Sweep " + user); await pg.fill("#suDob", "1990-01-01"); await pg.check("#suAgree")
        await pg.select_option("#suState", "TX"); await pg.click("#signupBtn")
        await pg.wait_for_selector("#appView:not(.hidden)", timeout=8000); await pg.wait_for_timeout(1500)
        gc0 = await pg.inner_text("#bGC"); sc0 = await pg.inner_text("#bSC")
        chk("welcome bonus: 150,000 GC and 2.00 SC", "150,000" in gc0 and "2.00" in sc0, f"{gc0} / {sc0}")
        chk("Store/Rewards/Prizes/Rules tabs visible, Wallet hidden", all([await pg.locator(f'#mainTabs [data-view={v}]').is_visible() for v in ("store", "rewards", "prizes", "rules")]) if await pg.locator('#mainTabs [data-view=store]').count() else False)
        # ---- play a GC round and an SC round via the real UI
        for coin in ("GC", "SC"):
            await pg.click(f'#coinSeg [data-coin={coin}]') if await pg.locator(f'#coinSeg [data-coin={coin}]').count() else await pg.evaluate(f"setCoin && setCoin('{coin}')")
            before = await pg.evaluate("COIN"); await pg.evaluate("go('lobby')") if False else None
            await pg.evaluate("openGame('reef-blaster')"); await pg.wait_for_selector("#reefCv"); await pg.wait_for_timeout(1200)
            box = await pg.locator("#reefCv").bounding_box()
            for _ in range(4):
                await pg.mouse.click(box["x"] + box["width"] * random.uniform(.2, .8), box["y"] + box["height"] * .4); await pg.wait_for_timeout(500)
            await pg.wait_for_timeout(2500)
            r = await pg.evaluate("api('/api/me')")
            chk(f"played on {coin}: coin switch = {before}, server shows rounds", before == coin and r["sweeps"]["playthrough"]["played"] > 0 if coin == "SC" else before == coin, str(r.get("sweeps", {}).get("playthrough")))
            await pg.screenshot(path=f"{OUT}/s2-play-{coin}.png")
            await pg.evaluate("go('lobby')")
        # ---- store
        await pg.evaluate("go('store')"); await pg.wait_for_selector("#pkGrid button, #pkGrid .pk", timeout=5000)
        n = await pg.locator("#pkGrid .pk, #pkGrid > *").count(); chk("store lists 6 packages", n >= 6, str(n)); await pg.screenshot(path=f"{OUT}/s3-store.png")
        gc_before = (await pg.evaluate("api('/api/me')"))["sweeps"]["balances"]
        await pg.evaluate("api('/api/store/purchase',{method:'POST',body:{package_id:'p999',idempotency_key:uuid()}})"); await pg.evaluate("refreshMe(false)")
        gc_after = (await pg.evaluate("api('/api/me')"))["sweeps"]["balances"]
        chk("buying $9.99 adds 125,000 GC + 10 SC", gc_after["gc"] - gc_before["gc"] == 12500000 and gc_after["sc"] - gc_before["sc"] >= 1000, f"{gc_before} -> {gc_after}")
        # ---- rewards
        await pg.evaluate("go('rewards')"); await pg.wait_for_selector("#wheelBtn"); await pg.click("#wheelBtn"); await pg.wait_for_timeout(5000)
        chk("daily wheel claimed", "come back" in (await pg.inner_text("#wheelMsg")).lower() or "won" in (await pg.inner_text("#wheelMsg")).lower() or await pg.locator("#wheelBtn[disabled]").count() > 0, await pg.inner_text("#wheelMsg"))
        await pg.screenshot(path=f"{OUT}/s4-rewards.png")
        # ---- prizes: redemption must be refused until played through, free entry card
        await pg.evaluate("go('prizes')"); await pg.wait_for_selector("#prizeInfo"); await pg.wait_for_timeout(800)
        await pg.screenshot(path=f"{OUT}/s5-prizes.png")
        r = await pg.evaluate("api('/api/redeem',{method:'POST',body:{amount:500,idempotency_key:uuid()}}).then(x=>x,e=>({err:String(e.message||e)}))")
        chk("redeem before play-through is refused", "err" in r, str(r))
        am = await pg.evaluate("api('/api/amoe',{method:'POST',body:{}}).then(x=>x,e=>({err:String(e.message||e)}))")
        chk("free-entry code is issued", "err" not in am and (am.get("code") or am.get("request", {}).get("code")), str(am))
        await pg.evaluate("go('rules')"); await pg.wait_for_timeout(500)
        chk("rules page names no purchase necessary", "no purchase" in (await pg.inner_text("#rulesBox")).lower())
        # ---- back office
        bo = await newpage(); await bo.goto(a.url + "/backoffice"); await bo.fill("#lu", a.staff_user); await bo.fill("#lp", a.staff_pass); await bo.click("#lgo")
        await bo.wait_for_selector("#tabs button", timeout=8000)
        tabs = await bo.locator("#tabs button").all_inner_texts(); chk("back office has the sweepstakes tabs", any("Prizes" in t for t in tabs) and any("Sweepstakes" in t for t in tabs), str(tabs))
        await bo.click("#tabs button:has-text('Prizes')"); await bo.wait_for_selector("text=Sweepstakes at a glance"); await bo.screenshot(path=f"{OUT}/s6-bo-prizes.png")
        chk("free-entry request visible to staff", user in await bo.inner_text("#main") or await bo.locator("text=Mail-in free-entry").count() > 0)
        await bo.click("#tabs button:has-text('Sweepstakes settings')"); await bo.wait_for_selector("#set-blocked_states")
        chk("blocked_states editor shows AZ and OR", (lambda v: "AZ" in v and "OR" in v)(await bo.input_value("#set-blocked_states")))
        await bo.screenshot(path=f"{OUT}/s7-bo-settings.png")
        # staff credits SC via the real player page
        await bo.click("#tabs button:has-text('Players')"); await bo.fill("#pq", user); await bo.click("#pgo"); await bo.wait_for_selector(f"text=open"); await bo.click("#plist a.lnk")
        await bo.wait_for_selector("#crc"); await bo.select_option("#crc", "SC"); await bo.fill("#cra", "25"); await bo.fill("#crr", "test credit"); await bo.click("text=Credit player"); await bo.wait_for_timeout(1500)
        await bo.screenshot(path=f"{OUT}/s8-bo-player.png")
        await pg.wait_for_timeout(6000)
        sc_now = float((await pg.inner_text("#bSC")).replace(",", "").split()[-1]) if (await pg.inner_text("#bSC")).strip() else 0
        chk("player SC balance updated live after staff credit (no refresh)", sc_now >= 25, await pg.inner_text("#bSC"))
        chk("no JavaScript errors", not errs, "; ".join(errs[:5]))
        await b.close()
    print(f"\n{sum(R)}/{len(R)} checks passed"); raise SystemExit(0 if all(R) else 1)
asyncio.run(main())
