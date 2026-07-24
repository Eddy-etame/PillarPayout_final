'use client';
// useLocale — React binding for the purchasing-power locale layer (lib/locale).
//
//   const loc = useLocale();  // { country, currency, symbol, minBet, step,
//                             //   defaultBet:[a,b], maxBet, abVariant,
//                             //   defaultBetResolved, ... }
//
// SSR-stable: the first render (server + hydration) always uses the Cameroon /
// FCFA seed with variant 'A', so the markup matches and there is no hydration
// warning. After mount it refines synchronously to the Accept-Language guess,
// then asynchronously to the IP-geo result. Only ever moves fallback -> real.
import { useEffect, useState } from 'react';
import { detectLocale, getLocale, resolveDefaultBet, FALLBACK } from '@/lib/locale';

// Deterministic seed — no navigator, no localStorage — identical on both sides.
const SEED = { ...FALLBACK, abVariant: 'A', defaultBetResolved: resolveDefaultBet(FALLBACK, 'A') };

export function useLocale() {
  const [loc, setLoc] = useState(SEED);

  useEffect(() => {
    let alive = true;
    // 1) instant refinement from Accept-Language + the real per-device A/B variant
    setLoc(getLocale());
    // 2) best-effort IP-geo refinement (keyless, times out to the language guess)
    detectLocale()
      .then((l) => {
        if (alive && l) setLoc(l);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return loc;
}

export default useLocale;
