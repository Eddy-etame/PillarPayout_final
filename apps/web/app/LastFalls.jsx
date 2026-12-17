'use client';
// The room's last crash points, read from the public provably-fair record.
// `rounds` rows exist only after a round's reveal, so this can never expose a
// live outcome. No data → nothing rendered (an empty strip is not a design).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getSupabase } from '@/lib/supabase/client';
import { formatMultiplier, multiplierTier } from '@/lib/format';
import styles from './not-found.module.css';

const TIER = { low: styles.low, mid: styles.mid, high: styles.high };

export default function LastFalls() {
  const [rows, setRows] = useState(null);

  useEffect(() => {
    let alive = true;
    const sb = getSupabase();
    if (!sb) return undefined;
    sb.from('rounds')
      .select('id, crash_point')
      .order('id', { ascending: false })
      .limit(12)
      .then(({ data, error }) => {
        if (alive && !error && Array.isArray(data) && data.length) setRows(data);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!rows) return null;
  return (
    <section className={styles.falls} aria-label="Derniers tours de la salle">
      <div className={styles.fallsHead}>
        <span className="pp-eyebrow">Pendant ce temps, dans la salle</span>
        <span className={styles.round}>Tour #{rows[0].id}</span>
      </div>
      <ol className={styles.chips}>
        {rows.map((r) => (
          <li key={r.id} className={`${styles.chip} ${TIER[multiplierTier(r.crash_point)]}`}>
            {formatMultiplier(r.crash_point)}
          </li>
        ))}
      </ol>
      <Link href="/fairness" className={styles.verify}>
        Chacun de ces tours se recalcule dans votre navigateur →
      </Link>
    </section>
  );
}
