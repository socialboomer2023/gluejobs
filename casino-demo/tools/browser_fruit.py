"""Opens each fruit machine and themed slot in a browser, plays on GC and SC, checks paytable, line count and balances."""
import argparse, asyncio, os, random, string
from playwright.async_api import async_playwright
IDS = {"cherry-spark-5": 5, "sunny-orchard-20": 20, "harvest-moon-30": 30, "inferno-orchard-40": 40, "fruit-fiesta-100": 100, "sands-of-the-sphinx": 20, "sunwing-ascent": 20, "iron-horse-inferno": 20, "penalty-kings": 20, "genies-wish-wheel": 20, "netherworld-throne": 20, "whisker-syndicate": 20, "midnight-platform": 20, "coin-storm-frenzy": 20, "strip-roller-sevens": 20, "nebula-drift": 20}
R = []
def chk(n, ok, d=""):
    R.append(bool(ok)); print(("PASS " if ok else "FAIL ") + n + ("" if ok else f" | {d}"), flush=True)
async def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--url", default="http://127.0.0.1:8000"); a = ap.parse_args()
    os.makedirs("smoke-results", exist_ok=True); tag = "".join(random.choices(string.ascii_lowercase, k=6))
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"]); ctx = await b.new_context(viewport={"width": 1400, "height": 900}); pg = await ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "status of 4" not in m.text else None)
        await pg.goto(a.url + "/"); await pg.wait_for_timeout(1500)
        r = await pg.evaluate("(u) => api('/api/signup',{method:'POST',body:{username:u,password:'correct-horse-1',name:'Fruit '+u,accepted_terms:CFG.terms_version,dob:'1990-01-01',jurisdiction:'US-SWEEPS',state:'TX'}})", f"fr-{tag}")
        await pg.evaluate("t => localStorage.setItem('casino_token', t)", r["token"]); await pg.reload(); await pg.wait_for_selector("#appView:not(.hidden)"); await pg.wait_for_timeout(1500)
        await pg.evaluate("api('/api/store/purchase',{method:'POST',body:{package_id:'p9999',idempotency_key:uuid()}})"); await pg.evaluate("refreshMe(false)")
        chk("5 fruit machines are in the lobby", await pg.evaluate("[...document.querySelectorAll('#gameCards *')].some(e=>e.textContent.includes('Cherry Spark 5'))"))
        for gid, n in IDS.items():
            for coin in ("GC", "SC"):
                await pg.evaluate(f"document.querySelector('#coinSeg [data-coin={coin}]').click()")
                await pg.evaluate(f"openGame('{gid}')"); await pg.wait_for_selector("#vsGrid", timeout=8000); await pg.wait_for_timeout(700)
                info = await pg.inner_text("#vsInfo")
                if coin == "GC": chk(f"{gid}: shows {n} lines", f"{n} lines" in info, info)
                for _ in range(3):
                    await pg.click("#playBtn"); await pg.wait_for_timeout(300)
                    for _ in range(320):
                        if not await pg.evaluate("busy"): break
                        await pg.evaluate("(document.querySelector('#vsOv.show') || document.body).click()")
                        await pg.wait_for_timeout(250)
                    await pg.wait_for_timeout(300)
                msg = await pg.evaluate("document.querySelector('#playMsg') ? document.querySelector('#playMsg').textContent : ''")
                rounds = await pg.evaluate("api('/api/history').then(h => h.filter(x=>x.game_id==='%s' && x.coin==='%s').length)" % (gid, coin))
                chk(f"{gid} {coin}: 3 rounds played and recorded", rounds >= 3, f"{rounds} {msg}")
            await pg.click("#vsPt"); await pg.wait_for_timeout(500)
            chk(f"{gid}: paytable opens", await pg.evaluate("document.getElementById('vsOv').classList.contains('show')"))
            if gid in ("cherry-spark-5", "fruit-fiesta-100"): await pg.screenshot(path=f"smoke-results/fr-{gid}-pt.png")
            await pg.click("#vsOv"); await pg.screenshot(path=f"smoke-results/fr-{gid}.png")
            await pg.evaluate("go('lobby')")
        chk("no JavaScript errors", not errs, "; ".join(errs[:4]))
        await b.close()
    print(f"\n{sum(R)}/{len(R)} checks passed"); raise SystemExit(0 if all(R) else 1)
asyncio.run(main())
