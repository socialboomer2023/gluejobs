"""Plays the Gilded Scratch card in a browser on GC and SC."""
import asyncio, os, random, string, sys
from playwright.async_api import async_playwright
async def main():
    url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"; os.makedirs("smoke-results", exist_ok=True); ok = []
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"]); pg = await (await b.new_context(viewport={"width": 1400, "height": 900})).new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(url + "/"); await pg.wait_for_timeout(1200)
        u = "sc-" + "".join(random.choices(string.ascii_lowercase, k=6))
        r = await pg.evaluate("(u) => api('/api/signup',{method:'POST',body:{username:u,password:'correct-horse-1',name:'Scratch '+u,accepted_terms:CFG.terms_version,dob:'1990-01-01',jurisdiction:'US-SWEEPS',state:'TX'}})", u)
        await pg.evaluate("t => localStorage.setItem('casino_token', t)", r["token"]); await pg.reload(); await pg.wait_for_selector("#appView:not(.hidden)"); await pg.wait_for_timeout(1200)
        for coin in ("GC", "SC"):
            await pg.evaluate(f"document.querySelector('#coinSeg [data-coin={coin}]').click()")
            await pg.evaluate("openGame('gilded-scratch')"); await pg.wait_for_selector("#scGrid")
            for _ in range(3):
                await pg.click("#playBtn")
                for _ in range(60):
                    await pg.wait_for_timeout(250)
                    if not await pg.evaluate("busy"): break
            n = await pg.evaluate("document.querySelectorAll('.sc-cell.open').length"); h = await pg.evaluate("api('/api/history').then(h=>h.filter(x=>x.game_id==='gilded-scratch'&&x.coin==='%s').length)" % coin)
            print(("PASS" if n == 9 and h >= 3 else "FAIL"), f"scratch {coin}: cells revealed {n}, rounds recorded {h}"); ok.append(n == 9 and h >= 3)
            await pg.screenshot(path=f"smoke-results/scratch-{coin}.png"); await pg.evaluate("go('lobby')")
        print(("PASS" if not errs else "FAIL"), "no JS errors", errs[:3]); ok.append(not errs); await b.close()
    raise SystemExit(0 if all(ok) else 1)
asyncio.run(main())
