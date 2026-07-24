import sys, os, json
from playwright.sync_api import sync_playwright
os.environ["PLAYWRIGHT_BROWSERS_PATH"] = r"C:\Users\Mommy Jayce\Desktop\Boxing Center\Portet\scrapers\.playwright-browsers"
url = sys.argv[1]
with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"])
    pg = b.new_context(viewport={"width": 1280, "height": 800}, device_scale_factor=1).new_page()
    pg.goto(url, wait_until="load", timeout=60000)
    pg.wait_for_timeout(3000)
    for y in [0, 1945, 2801]:
        pg.evaluate(f"window.scrollTo(0,{y})")
        pg.wait_for_timeout(400)
        info = pg.evaluate("""() => {
          const q = s => document.querySelector(s);
          const canvas = document.querySelector('canvas');
          const asc = [...document.querySelectorAll('div')].find(d => d.className && d.className.includes && /ascCanvas|acts/.test(d.className));
          // find the fixed canvas wrapper: first div child of main
          const main = document.querySelector('main');
          const ascWrap = main && main.firstElementChild && main.querySelector('div[aria-hidden]');
          const rectOf = el => el ? (r=>({top:Math.round(r.top),left:Math.round(r.left),w:Math.round(r.width),h:Math.round(r.height)}))(el.getBoundingClientRect()) : null;
          // walk ancestors of canvas for transform/filter/willChange
          let tf = [];
          let n = canvas;
          while (n && n !== document.documentElement) {
            const cs = getComputedStyle(n);
            if (cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none' || cs.willChange !== 'auto' || cs.contain !== 'none') {
              tf.push({tag:n.tagName, cls:(n.className||'').toString().slice(0,40), transform:cs.transform, filter:cs.filter, willChange:cs.willChange, contain:cs.contain, position:cs.position});
            }
            n = n.parentElement;
          }
          const canvasCS = canvas ? getComputedStyle(canvas) : null;
          const wrapCS = canvas && canvas.parentElement ? getComputedStyle(canvas.parentElement) : null;
          return {
            scrollY: window.scrollY,
            canvasRect: rectOf(canvas),
            canvasPos: canvasCS && canvasCS.position,
            wrapCls: canvas && canvas.parentElement ? (canvas.parentElement.className||'').toString() : null,
            wrapPos: wrapCS && wrapCS.position,
            wrapRect: rectOf(canvas && canvas.parentElement),
            transformedAncestors: tf,
          };
        }""")
        print("Y=", y, json.dumps(info, indent=1))
    b.close()
