# Scroll-aware screenshot helper. Captures the page at fractions of its scroll range.
# Usage: <venv-python> tools/shot_scroll.py <url> <outdir> <prefix> <w> <h> <frac1,frac2,...>
# fracs are 0..1 of (scrollHeight - viewport). Resilient: one slow frame won't abort the rest.
import sys, os
from playwright.sync_api import sync_playwright

os.environ["PLAYWRIGHT_BROWSERS_PATH"] = r"C:\Users\Mommy Jayce\Desktop\Boxing Center\Portet\scrapers\.playwright-browsers"

url = sys.argv[1]
outdir = sys.argv[2]
prefix = sys.argv[3]
w = int(sys.argv[4]) if len(sys.argv) > 4 else 1600
h = int(sys.argv[5]) if len(sys.argv) > 5 else 1000
fracs = [float(x) for x in sys.argv[6].split(",")] if len(sys.argv) > 6 else [0, 0.22, 0.46, 0.7, 0.95]

os.makedirs(outdir, exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"])
    pg = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1).new_page()
    pg.goto(url, wait_until="load", timeout=60000)
    pg.wait_for_timeout(3200)
    total = pg.evaluate("document.documentElement.scrollHeight - window.innerHeight")
    print("SCROLLRANGE", total)
    for f in fracs:
        y = int(total * f)
        pg.evaluate(f"window.scrollTo(0, {y})")
        pg.wait_for_timeout(1500)
        out = os.path.join(outdir, f"{prefix}_{int(f*100):03d}.png")
        try:
            pg.screenshot(path=out, timeout=60000, animations="disabled")
            print("SAVED", out, "y=", y)
        except Exception as e:
            print("FAILED", out, "y=", y, repr(e)[:120])
    b.close()
