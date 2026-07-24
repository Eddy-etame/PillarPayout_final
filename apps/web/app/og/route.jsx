// ============================================================================
// /og — the social card factory (next/og ImageResponse, 1200×630).
//
//   /og?t=Jouer%20—%20le%20pilier%20monte&k=Table%20en%20direct
//
// On-brand AURUM: graphite ground (#08090D) under a molten-gold glow, warm
// off-white type (#ECE7DD), a gold hairline rule and the REAL logo mark (the
// rembg PNG at public/brand/og-mark.png — never an SVG recreation).
//
// Node runtime so the mark can be read straight off disk and inlined as a data
// URI: no network fetch, so the card renders identically on Vercel, on Render
// and on a laptop with no connection. Cached for a day at the edge.
// ============================================================================
import { ImageResponse } from 'next/og';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Node runtime + dynamic: the card is parameterised by ?t/?k, so it must read
// searchParams (force-static would blank them). Caching is done with explicit
// headers below — deterministic input, so a long CDN TTL is safe.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const W = 1200;
const H = 630;

// Brand tokens (kept literal — ImageResponse has no access to CSS custom props).
const GRAPHITE = '#08090D';
const OFFWHITE = '#ECE7DD';
const GOLD = '#FFB020';
const GOLD_HOT = '#FFD25A';
const GOLD_DEEP = '#FF7A18';

// Read the mark once per lambda cold start, not per request.
let MARK = null;
function mark() {
  if (MARK === null) {
    try {
      const buf = readFileSync(join(process.cwd(), 'public', 'brand', 'og-mark.png'));
      MARK = `data:image/png;base64,${buf.toString('base64')}`;
    } catch {
      MARK = ''; // degrade to type-only card rather than 500 the crawler
    }
  }
  return MARK;
}

/** Clamp untrusted query text so a crafted URL can't blow up the layout. */
const clean = (v, max) => (v || '').replace(/\s+/g, ' ').trim().slice(0, max);

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const title = clean(searchParams.get('t'), 90) || 'PillarPayout — Vérifiez. Jouez. Encaissez.';
  const kicker = clean(searchParams.get('k'), 34) || 'Équité prouvable';
  const logo = mark();

  // Long titles step down a size so the card never overflows.
  const titleSize = title.length > 62 ? 62 : title.length > 44 ? 72 : 84;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          position: 'relative',
          background: GRAPHITE,
          fontFamily: 'sans-serif',
        }}
      >
        {/* Gold-as-light: two soft radial pools, never a flat gold wash. */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            background:
              'radial-gradient(760px 520px at 82% 12%, rgba(255,176,32,0.28), rgba(255,176,32,0) 62%),' +
              'radial-gradient(620px 480px at 8% 104%, rgba(255,122,24,0.20), rgba(255,122,24,0) 60%)',
          }}
        />
        {/* Warm vignette so the edges stay graphite and the type stays legible. */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            background: 'linear-gradient(105deg, rgba(8,9,13,0.94) 34%, rgba(8,9,13,0.30) 100%)',
          }}
        />

        {/* Content */}
        <div
          style={{
            position: 'relative',
            display: 'flex',
            width: '100%',
            height: '100%',
            padding: '68px 76px',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          {/* Left column — kicker, title, rule, domain */}
          <div style={{ display: 'flex', flexDirection: 'column', maxWidth: 730 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                fontSize: 24,
                letterSpacing: 6,
                textTransform: 'uppercase',
                color: GOLD,
                fontWeight: 600,
              }}
            >
              {kicker}
            </div>

            <div
              style={{
                display: 'flex',
                marginTop: 26,
                fontSize: titleSize,
                lineHeight: 1.06,
                letterSpacing: -1.6,
                color: OFFWHITE,
                fontWeight: 700,
              }}
            >
              {title}
            </div>

            {/* Gold hairline — the AURUM rule, not a box */}
            <div
              style={{
                display: 'flex',
                marginTop: 40,
                width: 320,
                height: 3,
                background: `linear-gradient(90deg, ${GOLD_HOT} 0%, ${GOLD} 46%, ${GOLD_DEEP} 78%, rgba(255,122,24,0) 100%)`,
              }}
            />

            <div
              style={{
                display: 'flex',
                marginTop: 30,
                fontSize: 27,
                color: 'rgba(236,231,221,0.62)',
                letterSpacing: 0.4,
              }}
            >
              pillarpayout.com · Équité prouvable · Mobile Money
            </div>
          </div>

          {/* Right column — the real mark, lit from behind */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 300,
              height: 430,
              position: 'relative',
            }}
          >
            <div
              style={{
                position: 'absolute',
                display: 'flex',
                width: 300,
                height: 300,
                borderRadius: 300,
                background: 'radial-gradient(circle, rgba(255,176,32,0.42) 0%, rgba(255,176,32,0) 68%)',
              }}
            />
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} width={268} height={382} alt="PillarPayout" style={{ objectFit: 'contain' }} />
            ) : (
              <div style={{ display: 'flex', fontSize: 120, color: GOLD, fontWeight: 700 }}>P</div>
            )}
          </div>
        </div>

        {/* Bottom gold seam — the pillar's light reaching the frame */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: 8,
            display: 'flex',
            background: `linear-gradient(90deg, ${GOLD_DEEP} 0%, ${GOLD} 38%, ${GOLD_HOT} 62%, ${GOLD_DEEP} 100%)`,
          }}
        />
      </div>
    ),
    {
      width: W,
      height: H,
      headers: { 'cache-control': 'public, max-age=86400, s-maxage=604800, immutable' },
    }
  );
}
