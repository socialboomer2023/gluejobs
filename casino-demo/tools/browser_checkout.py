"""Checks the test checkout in a browser: no one-click charge, validation, decline, approval, charged once, no card number sent."""
import asyncio, random, string, sys
from playwright.async_api import async_playwright
async def main():
    url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"; res = []
    def ck(n, ok): res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + n)
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"]); pg = await b.new_page(viewport={"width": 1400, "height": 900}); errs = []; calls = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("request", lambda r: calls.append(r.post_data) if "store/purchase" in r.url else None)
        await pg.goto(url + "/"); await pg.wait_for_timeout(1200)
        u = "ck-" + "".join(random.choices(string.ascii_lowercase, k=6))
        r = await pg.evaluate("(u)=>api('/api/signup',{method:'POST',body:{username:u,password:'correct-horse-1',name:'C '+u,accepted_terms:CFG.terms_version,dob:'1990-01-01',jurisdiction:'US-SWEEPS',state:'TX'}})", u)
        await pg.evaluate("t=>localStorage.setItem('casino_token',t)", r["token"]); await pg.reload(); await pg.wait_for_selector("#appView:not(.hidden)"); await pg.wait_for_timeout(1200)
        await pg.evaluate("go('store')"); await pg.wait_for_selector("#pkGrid button")
        bal = lambda: pg.evaluate("api('/api/me').then(m=>m.sweeps.balances)")
        before = await bal()
        await pg.click("#pkGrid button >> nth=2"); await pg.wait_for_selector("#ckPay"); await pg.screenshot(path="smoke-results/checkout.png")
        ck("clicking Buy opens a checkout and charges nothing", len(calls) == 0)
        await pg.click("#ckPay"); ck("18+ confirmation required", "18" in await pg.inner_text("#ckMsg") and not calls)
        await pg.check("#ckOk"); await pg.fill("#ckNum", "1234 5678 9012 3456"); await pg.click("#ckPay"); ck("invalid card number refused before any request", "not valid" in await pg.inner_text("#ckMsg") and not calls)
        await pg.fill("#ckNum", "4000 0000 0000 0002"); await pg.click("#ckPay"); await pg.wait_for_timeout(1200)
        ck("declined card shows the reason", "declined" in (await pg.inner_text("#ckMsg")).lower()); ck("no coins after a decline", await bal() == before)
        await pg.fill("#ckNum", "4242 4242 4242 4242"); await pg.dblclick("#ckPay"); await pg.wait_for_selector("#ckDone", timeout=8000)
        after = await bal(); ck("approved: 125,000 GC + 10 SC added once", after["gc"] - before["gc"] == 12500000 and after["sc"] - before["sc"] == 1000)
        ck("card number never sent to the server", all("4242" not in (c or "") for c in calls))
        await pg.screenshot(path="smoke-results/checkout-done.png"); await pg.click("#ckDone"); ck("no JavaScript errors", not errs)
        await b.close()
    print(f"{sum(res)}/{len(res)} checks passed"); raise SystemExit(0 if all(res) else 1)
asyncio.run(main())
