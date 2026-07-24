# Screenshot helper so agents can SEE their work.
# Usage: <venv-python> tools/shot.py <url> <outfile.png> [width] [height] [full]
import sys, os
from playwright.sync_api import sync_playwright

os.environ["PLAYWRIGHT_BROWSERS_PATH"] = r"C:\Users\Mommy Jayce\Desktop\Boxing Center\Portet\scrapers\.playwright-browsers"

url = sys.argv[1]
out = sys.argv[2]
w = int(sys.argv[3]) if len(sys.argv) > 3 else 1440
h = int(sys.argv[4]) if len(sys.argv) > 4 else 900
full = len(sys.argv) > 5 and sys.argv[5] == "full"

os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox"])
    pg = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1).new_page()
    pg.goto(url, wait_until="load", timeout=45000)
    pg.wait_for_timeout(2800)
    pg.screenshot(path=out, full_page=full)
    b.close()
print("SAVED", out)
