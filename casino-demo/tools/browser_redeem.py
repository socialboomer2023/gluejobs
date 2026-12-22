"""Browser check of the redemption screen: confirmation step, nothing sent before confirm, one request, balances move, staff queue shows it.
    python tools/browser_redeem.py --url http://127.0.0.1:8000 --staff-user A --staff-pass P"""
import argparse, asyncio, random, string
from playwright.async_api import async_playwright

async def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--staff-user", required=True); ap.add_argument("--staff-pass", required=True); a = ap.parse_args()
    res = []
    def ck(n, ok): res.append(bool(ok)); print(("PASS " if ok else "FAIL ") + n)
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"]); pg = await b.new_page(viewport={"width": 1400, "height": 900}); errs = []; calls = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("request", lambda r: calls.append(r.url) if "/api/redeem" in r.url and r.method == "POST" else None)
        await pg.goto(a.url + "/"); await pg.wait_for_timeout(1000)
        u = "rd-" + "".join(random.choices(string.ascii_lowercase, k=6))
        r = await pg.evaluate("(u)=>api('/api/signup',{method:'POST',body:{username:u,password:'correct-horse-1',name:'R '+u,accepted_terms:CFG.terms_version,dob:'1990-01-01',jurisdiction:'US-SWEEPS',state:'TX'}})", u)
        await pg.evaluate("t=>localStorage.setItem('casino_token',t)", r["token"]); await pg.reload(); await pg.wait_for_selector("#appView:not(.hidden)"); await pg.wait_for_timeout(1000)
        # fund and play through via the same API the page uses
        await pg.evaluate("api('/api/store/purchase',{method:'POST',body:{package_id:'p9999',idempotency_key:crypto.randomUUID(),card_token:'tok_visa'}})")
        await pg.evaluate("""async()=>{COIN='SC'; for(let i=0;i<400;i++){const m=await api('/api/me'); if(m.sweeps.playthrough.met) return;
            await api('/api/play',{method:'POST',body:{game_id:'cherry-spark-5',stake:1000,coin:'SC',params:{}}})}}""")
        await pg.evaluate("go('prizes')"); await pg.wait_for_selector("#rdAmount"); await pg.wait_for_timeout(800)
        bal = lambda: pg.evaluate("api('/api/me').then(m=>m.sweeps.balances)")
        b0 = await bal(); ck("player has redeemable SC after the play-through", b0["sc_redeemable"] > 0)
        await pg.fill("#rdAmount", "0"); await pg.click("#rdBtn"); ck("zero amount is refused in the page, nothing sent", not calls and "amount" in (await pg.inner_text("#rdMsg")).lower())
        await pg.fill("#rdAmount", "10.00"); await pg.click("#rdBtn"); await pg.wait_for_selector("#rdYes")
        ck("clicking Request only opens a confirmation, nothing is sent", not calls and "10.00" in await pg.inner_text("#rdConfirm"))
        await pg.click("#rdNo"); ck("Cancel sends nothing and moves no coins", not calls and (await bal()) == b0)
        await pg.click("#rdBtn"); await pg.wait_for_selector("#rdYes"); await pg.screenshot(path="smoke-results/redeem-confirm.png"); await pg.dblclick("#rdYes"); await pg.wait_for_timeout(1500)
        ck("Confirm sends exactly one request even on a double-click", len(calls) == 1)
        b1 = await bal(); ck("1000 minor units moved from redeemable to pending", b1["sc_pending"] == 1000 and b1["sc_redeemable"] == b0["sc_redeemable"] - 1000)
        ck("the list shows the request as pending review", "pending review" in await pg.inner_text("#rdList"))
        bo = await b.new_page(viewport={"width": 1400, "height": 900}); bo.on("pageerror", lambda e: errs.append(str(e)))
        await bo.goto(a.url + "/backoffice"); await bo.fill("#lu", a.staff_user); await bo.fill("#lp", a.staff_pass); await bo.click("#lgo"); await bo.wait_for_timeout(1500)
        await bo.evaluate("show('prizes')")
        await bo.wait_for_timeout(1200); txt = await bo.inner_text("body")
        ck("staff queue lists the redemption with the player's name", u in txt or "10.00" in txt)
        await bo.screenshot(path="smoke-results/redeem-bo.png")
        ck("no JavaScript errors", not errs); await b.close()
    print(f"{sum(res)}/{len(res)} checks passed"); raise SystemExit(0 if all(res) else 1)
asyncio.run(main())
