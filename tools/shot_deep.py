# Lightweight deep-scroll capture: smaller viewport + JPEG (faster software raster).
import sys, os
from playwright.sync_api import sync_playwright
os.environ["PLAYWRIGHT_BROWSERS_PATH"] = r"C:\Users\Mommy Jayce\Desktop\Boxing Center\Portet\scrapers\.playwright-browsers"
url, outdir, prefix = sys.argv[1], sys.argv[2], sys.argv[3]
fracs = [float(x) for x in sys.argv[4].split(",")]
w, h = 1280, 800
os.makedirs(outdir, exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"])
    pg = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1).new_page()
    pg.goto(url, wait_until="load", timeout=60000)
    pg.wait_for_timeout(3000)
    total = pg.evaluate("document.documentElement.scrollHeight - window.innerHeight")
    print("SCROLLRANGE", total, flush=True)
    for f in fracs:
        y = int(total * f)
        pg.evaluate(f"window.scrollTo(0, {y})")
        pg.wait_for_timeout(1600)
        out = os.path.join(outdir, f"{prefix}_{int(f*100):03d}.jpg")
        try:
            pg.screenshot(path=out, type="jpeg", quality=82, timeout=90000, animations="disabled")
            print("SAVED", out, "y=", y, flush=True)
        except Exception as e:
            print("FAILED", out, repr(e)[:90], flush=True)
    b.close()
