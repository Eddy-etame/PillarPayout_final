'use client';
// Profile — MONUMENT port of the legacy ProfilePage.
// Preserves every real feature of components/profile/ProfilePage.tsx (player
// balance, statistics, betting history, insurance history) and the referral /
// ambassador section. Data comes straight from Supabase (RLS-scoped to the
// signed-in user); money is never written here. The layout is editorial and
// asymmetric — oversized numerals separated by hairlines, never stacked cards.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { getSupabase } from '@/lib/supabase/client';
import { Button, Badge, Tabs, Spinner, useToast } from '@/components/ui';
import { formatFCFA, formatNumber, formatMultiplier } from '@/lib/format';
import { buildInviteShare, shareOrCopy } from '@/lib/share';
import { Reveal, CountUp, ScrollProgress } from '@/components/motion/Reveal';
import { kycStatusOf, KYC_LABELS } from '@/lib/kyc';
import ResponsibleGaming from './ResponsibleGaming';
import styles from './profile.module.css';

const REF_STATUS = {
  pending: { label: 'En attente', tone: 'default' },
  qualified: { label: 'Qualifié', tone: 'gold' },
  paid: { label: 'Payé', tone: 'mint' },
};
const INS_TYPE = { basic: 'Basique', premium: 'Premium', elite: 'Élite' };
const INS_STATUS = {
  active: { label: 'Active', tone: 'gold' },
  claimed: { label: 'Réclamée', tone: 'mint' },
  expired: { label: 'Expirée', tone: 'default' },
};

function dateFR(d) {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleDateString('fr-CM', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return '—';
  }
}
function dateTimeFR(d) {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleDateString('fr-CM', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

export default function ProfilePage() {
  const { user, profile, loading: authLoading } = useAuth();
  const toast = useToast();

  const [tab, setTab] = useState('stats');
  const [bets, setBets] = useState([]);
  const [insurance, setInsurance] = useState([]);
  const [referrals, setReferrals] = useState([]);
  const [refNames, setRefNames] = useState({});
  const [loadingData, setLoadingData] = useState(true);
  const [origin, setOrigin] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    const sb = getSupabase();
    if (!user || !sb) {
      setLoadingData(false);
      return;
    }
    let alive = true;
    setLoadingData(true);
    (async () => {
      const [betsRes, insRes, refRes] = await Promise.all([
        sb.from('bets').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(1000),
        sb.from('bet_insurance').select('*').eq('user_id', user.id).order('purchased_at', { ascending: false }).limit(50),
        sb.from('referrals').select('*').eq('referrer_id', user.id).order('created_at', { ascending: false }),
      ]);
      if (!alive) return;
      const refData = refRes.data || [];
      setBets(betsRes.data || []);
      setInsurance(insRes.data || []);
      setReferrals(refData);

      // Resolve referred usernames (best-effort via the public leaderboard view).
      const ids = [...new Set(refData.map((r) => r.referred_id).filter(Boolean))];
      if (ids.length) {
        const { data: names } = await sb.from('public_leaderboard').select('id,username').in('id', ids);
        if (alive && names) {
          const map = {};
          names.forEach((n) => {
            map[n.id] = n.username;
          });
          setRefNames(map);
        }
      }
      if (alive) setLoadingData(false);
    })().catch(() => {
      if (alive) setLoadingData(false);
    });
    return () => {
      alive = false;
    };
  }, [user]);

  const stats = useMemo(() => {
    let wins = 0,
      losses = 0,
      wagered = 0,
      won = 0,
      lost = 0,
      biggestWin = 0,
      biggestLoss = 0,
      highestMult = 0;
    for (const b of bets) {
      const amt = Number(b.amount) || 0;
      const win = Number(b.winnings) || 0;
      wagered += amt;
      if (b.result === 'win') {
        wins++;
        won += win;
        if (win > biggestWin) biggestWin = win;
        const m = Number(b.cashout_multiplier) || Number(b.final_multiplier) || 0;
        if (m > highestMult) highestMult = m;
      } else if (b.result === 'loss') {
        losses++;
        lost += amt;
        if (amt > biggestLoss) biggestLoss = amt;
      }
    }
    const settled = wins + losses;
    return {
      total: bets.length,
      wins,
      losses,
      wagered,
      won,
      lost,
      biggestWin,
      biggestLoss,
      highestMult,
      winRate: settled ? (wins / settled) * 100 : 0,
      net: won - wagered,
      avgBet: bets.length ? wagered / bets.length : 0,
    };
  }, [bets]);

  const refStats = useMemo(
    () => ({
      count: referrals.length,
      qualified: referrals.filter((r) => r.status !== 'pending').length,
      earnings: referrals.reduce((s, r) => s + (Number(r.reward_amount) || 0), 0),
    }),
    [referrals]
  );

  const code = profile?.referral_code || '';
  // /r/<code> — la route qui COMPTE le clic avant de rediriger (migration 0009).
  // L'ancien `/?ref=` n'était mesurable par personne : un lien partagé ne laissait
  // aucune trace tant qu'il ne produisait pas une inscription.
  //
  // Le texte et le lien viennent de lib/share, pas d'ici : la même phrase et le
  // même format d'URL partent du profil, de la barre de /play et du cadre de
  // gain. Un deuxième message écrit à la main finirait par diverger — et c'est
  // ce message qui EST la publicité.
  const shareData = useMemo(() => (origin && code ? buildInviteShare({ code }) : null), [origin, code]);
  const shareUrl = shareData?.url || '';
  const waHref = shareData?.waHref || '';

  const copy = async (text, msg) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.success(msg);
    } catch {
      toast.error('Copie impossible');
    }
  };
  const share = async () => {
    if (!shareData) return;
    const result = await shareOrCopy(shareData, { where: 'profile' });
    if (result === 'copied') toast.success('Message et lien copiés — collez-les sur WhatsApp.');
    else if (result === 'failed') toast.error('Partage impossible');
  };

  // --- Gated states -------------------------------------------------------
  if (authLoading) {
    return (
      <div className="pp-container">
        <div className={styles.center}>
          <Spinner size="lg" />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <main className={`pp-container ${styles.page}`}>
        {/* The headline here used to be "Connectez-vous." — an instruction, not a
            reason, over ~60% dead space. It told a visitor what to do without
            ever saying what was behind the door. Now the door is glass: the four
            things this account actually holds are listed, including the limits
            and self-exclusion tools most betting sites bury. Leading with
            "vos limites" is deliberate — on a real-money product, showing the
            brakes is the trust move, and it is the brand's whole position. */}
        <div className={styles.gateGrid}>
          <div className={styles.gate}>
            <Reveal as="span" className="pp-eyebrow">Profil</Reveal>
            <Reveal as="h1" variant="up" delay={70} className={styles.name}>
              Vos chiffres.<br />Vos limites.
            </Reveal>
            <Reveal as="p" delay={160} className="pp-muted">
              Votre solde, chaque tour que vous avez joué, vos filleuls — et les
              garde-fous que vous fixez vous-même.
            </Reveal>
            <Reveal delay={250} className={styles.gateCtas}>
              <Link href="/auth" className="pp-btn pp-btn--gold pp-btn--lg">
                Connexion
              </Link>
              <Link href="/play" className="pp-btn pp-btn--ghost pp-btn--lg">
                Essayer en démo →
              </Link>
            </Reveal>
          </div>

          <Reveal delay={200} className={styles.gateAside}>
            <ul className={styles.gateList}>
              <li>
                <b>Solde &amp; historique</b>
                <span>Chaque mise, chaque retrait, horodatés.</span>
              </li>
              <li>
                <b>Statistiques</b>
                <span>Multiplicateur moyen, meilleur tour, séries.</span>
              </li>
              <li>
                <b>Parrainage</b>
                <span>Votre code, vos filleuls, vos gains de parrain.</span>
              </li>
              <li>
                <b>Jeu responsable</b>
                <span>Limites de dépôt et de perte, auto-exclusion.</span>
              </li>
            </ul>
          </Reveal>
        </div>
      </main>
    );
  }

  const username = profile?.username || 'Joueur';
  const initial = username.charAt(0).toUpperCase();
  // État réel de la vérification d'identité. kycStatusOf() lit kyc_status et
  // retombe sur l'ancien booléen is_verified quand la migration 0012 n'est pas
  // encore appliquée — jamais d'invention de « vérifié ».
  const kycStatus = kycStatusOf(profile);

  return (
    <main className={`pp-container ${styles.page}`}>
      <ScrollProgress />
      <div className={styles.shell}>
        {/* 00 · Identity masthead */}
        <header className={styles.masthead}>
          <div className={styles.idLeft}>
            <Reveal as="span" className="pp-eyebrow">
              Profil joueur — Membre {new Date(profile?.created_at || Date.now()).getFullYear()}
            </Reveal>
            <Reveal as="div" variant="up" delay={70} className={styles.idHeadRow}>
              <div className={styles.avatar} aria-hidden="true">
                {initial}
              </div>
              <h1 className={styles.name}>{username}</h1>
            </Reveal>
            <Reveal as="div" delay={160} className={styles.badgeRow}>
              {profile?.is_ambassador && (
                <Badge tone="gold" dot>
                  Ambassadeur
                </Badge>
              )}
              {/* Le badge n'est plus décoratif : il porte l'état RÉEL du dossier
                  (kyc_status, avec repli sur l'ancien booléen is_verified) et,
                  tant que l'identité n'est pas validée, il EST le lien vers la
                  page qui la débloque. Un badge « Non vérifié » sur lequel on ne
                  peut pas cliquer est une impasse : le joueur découvre le blocage
                  au moment du retrait, c'est-à-dire au pire moment possible. */}
              {kycStatus === 'verified' ? (
                <Badge tone="mint" dot>Identité vérifiée</Badge>
              ) : (
                <Link href="/profile/verification" className={styles.kycLink}>
                  <Badge tone={KYC_LABELS[kycStatus]?.tone || 'default'} dot={kycStatus !== 'unverified'}>
                    {KYC_LABELS[kycStatus]?.label || 'Non vérifié'}
                  </Badge>
                  <span className={styles.kycCta}>
                    {kycStatus === 'pending' ? 'Suivre le dossier →' : 'Vérifier pour retirer →'}
                  </span>
                </Link>
              )}
            </Reveal>
          </div>
          <Reveal as="div" variant="up" delay={120} className={styles.idRight}>
            <span className="pp-eyebrow">Solde disponible</span>
            <CountUp
              as="span"
              className={styles.balanceValue}
              value={profile?.balance ?? 0}
              duration={1500}
              format={formatNumber}
              suffix={<small>FCFA</small>}
            />
          </Reveal>
        </header>

        {/* 01 · Figures — oversized editorial numerals */}
        <section className={styles.sec}>
          <Reveal as="div" variant="up" className={styles.secHead}>
            <span className={styles.secIndex}>01</span>
            <h2 className={styles.secTitle}>Le palmarès.</h2>
          </Reveal>
          <div className={styles.figures}>
            <Reveal as="div" variant="up" className={styles.figureLead}>
              <span className={styles.figureLeadLabel}>Taux de gain</span>
              <CountUp
                as="span"
                className={styles.figureLeadNum}
                value={stats.winRate}
                duration={1400}
                format={(v) => v.toFixed(1)}
                suffix={<em>%</em>}
              />
              <span className={styles.figureNote}>
                <b>{formatNumber(stats.wins)} gains</b> · <s>{formatNumber(stats.losses)} pertes</s>
              </span>
            </Reveal>
            <Reveal as="div" variant="stagger" className={styles.figureGrid}>
              <Figure style={{ '--i': 0 }} label="Paris joués" value={<CountUp value={stats.total} format={formatNumber} />} />
              <Figure style={{ '--i': 1 }} label="Total misé" value={<CountUp value={stats.wagered} format={formatFCFA} />} tone="gold" />
              <Figure style={{ '--i': 2 }} label="Plus gros gain" value={<CountUp value={stats.biggestWin} format={formatFCFA} />} tone="win" />
              <Figure style={{ '--i': 3 }} label="Multiplicateur max" value={<CountUp value={stats.highestMult} format={formatMultiplier} />} tone="shock" />
            </Reveal>
          </div>
        </section>

        {/* 02 · Referral / ambassador */}
        <section className={styles.sec}>
          <Reveal as="div" variant="up" className={styles.secHead}>
            <span className={styles.secIndex}>02</span>
            <div>
              <h2 className={styles.secTitle}>Parrainez, gagnez.</h2>
              <p className={styles.secSub}>
                Partagez votre code. Vous gagnez une commission quand vos filleuls jouent.
              </p>
            </div>
          </Reveal>

          <div className={styles.refWrap}>
            <div className={styles.refLeft}>
              <div>
                <span className={styles.fieldLabel}>Votre code de parrainage</span>
                <button
                  type="button"
                  className={styles.codeBox}
                  onClick={() => copy(code, 'Code de parrainage copié !')}
                  aria-label="Copier le code de parrainage"
                >
                  <span className={styles.codeVal}>{code || '—'}</span>
                  <span className={styles.copyHint}>COPIER</span>
                </button>
              </div>
              <div className={styles.refActions}>
                {/* WhatsApp d'abord : c'est le canal réel du marché camerounais.
                    Le message part déjà écrit, le lien compte le clic. */}
                <a
                  className="pp-btn pp-btn--gold"
                  href={waHref || undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-disabled={!waHref}
                >
                  Partager sur WhatsApp
                </a>
                <Button variant="ghost" onClick={() => copy(shareUrl, 'Lien de parrainage copié !')} disabled={!shareUrl}>
                  Copier le lien
                </Button>
                {typeof navigator !== 'undefined' && navigator.share && (
                  <Button variant="ghost" onClick={share} disabled={!shareUrl}>
                    Autres applis
                  </Button>
                )}
              </div>
              {shareUrl && <p className={styles.shareUrl}>{shareUrl}</p>}
              <Link href="/profile/ambassador" className={styles.refMore}>
                {profile?.is_ambassador
                  ? 'Tableau de bord ambassadeur — clics, filleuls, gains →'
                  : 'Voir mes chiffres de parrainage en détail →'}
              </Link>
            </div>

            <div className={styles.refRight}>
              <Reveal as="div" variant="up" className={styles.refMetrics}>
                <Figure
                  style={{ '--i': 0 }}
                  label="Joueurs parrainés"
                  value={<CountUp value={refStats.count} format={formatNumber} />}
                  note={refStats.count ? `${refStats.qualified} qualifiés` : 'Aucun pour l’instant'}
                />
                <Figure style={{ '--i': 1 }} label="Gains de parrainage" value={<CountUp value={refStats.earnings} format={formatFCFA} />} tone="win" />
              </Reveal>

              {referrals.length > 0 && (
                <ul className={styles.refList}>
                  {referrals.slice(0, 8).map((r) => {
                    const st = REF_STATUS[r.status] || REF_STATUS.pending;
                    return (
                      <li key={r.id} className={styles.refListRow}>
                        <span className={styles.refName}>
                          {refNames[r.referred_id] || `Joueur ${String(r.referred_id).slice(0, 6)}`}
                        </span>
                        <Badge tone={st.tone}>{st.label}</Badge>
                        <span className={styles.refReward}>{formatFCFA(r.reward_amount)}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </section>

        {/* 03 · Detail — stats / history / insurance */}
        <section className={styles.sec}>
          <Reveal as="div" variant="up" className={styles.secHead}>
            <span className={styles.secIndex}>03</span>
            <h2 className={styles.secTitle}>Le détail.</h2>
          </Reveal>

          <div className={styles.tabsRow}>
            <Tabs
              full
              value={tab}
              onChange={setTab}
              items={[
                { value: 'stats', label: 'Statistiques' },
                { value: 'bets', label: 'Historique' },
                { value: 'insurance', label: 'Assurance' },
              ]}
            />
          </div>

          <div className={styles.content}>
            {loadingData ? (
              <div className={styles.center}>
                <Spinner />
              </div>
            ) : tab === 'stats' ? (
              <Reveal as="div" variant="stagger" className={styles.detailGrid}>
                <div className={styles.detailCol} style={{ '--i': 0 }}>
                  <div className={styles.detailColHead}>Général</div>
                  <Row k="Total des paris" v={formatNumber(stats.total)} />
                  <Row k="Gains" v={formatNumber(stats.wins)} cls={styles.pos} />
                  <Row k="Pertes" v={formatNumber(stats.losses)} cls={styles.neg} />
                  <Row k="Taux de gain" v={`${stats.winRate.toFixed(1)} %`} />
                </div>
                <div className={styles.detailCol} style={{ '--i': 1 }}>
                  <div className={styles.detailColHead}>Finances</div>
                  <Row k="Total misé" v={formatFCFA(stats.wagered)} />
                  <Row k="Total gagné" v={formatFCFA(stats.won)} cls={styles.pos} />
                  <Row k="Total perdu" v={formatFCFA(stats.lost)} cls={styles.neg} />
                  <Row k="Résultat net" v={formatFCFA(stats.net)} cls={stats.net >= 0 ? styles.pos : styles.neg} />
                </div>
                <div className={styles.detailCol} style={{ '--i': 2 }}>
                  <div className={styles.detailColHead}>Records</div>
                  <Row k="Plus gros gain" v={formatFCFA(stats.biggestWin)} cls={styles.pos} />
                  <Row k="Plus grosse perte" v={formatFCFA(stats.biggestLoss)} cls={styles.neg} />
                  <Row k="Multiplicateur max" v={formatMultiplier(stats.highestMult)} cls={styles.gold} />
                  <Row k="Mise moyenne" v={formatFCFA(stats.avgBet)} />
                </div>
              </Reveal>
            ) : tab === 'bets' ? (
              bets.length ? (
                <ul className={styles.list}>
                  {bets.slice(0, 50).map((b) => (
                    <li key={b.id} className={styles.row}>
                      <div className={styles.rowLeft}>
                        <span className={styles.rowTitle}>Tour #{b.round_id ?? '—'}</span>
                        <span className={styles.rowMeta}>{dateTimeFR(b.created_at)}</span>
                      </div>
                      <div className={styles.rowRight}>
                        <span className={styles.amount}>{formatFCFA(b.amount)}</span>
                        {b.result === 'win' ? (
                          <span className={styles.win}>
                            {formatMultiplier(b.cashout_multiplier || b.final_multiplier)} · +{formatFCFA(b.winnings)}
                          </span>
                        ) : b.result === 'loss' ? (
                          <span className={styles.loss}>Perdu</span>
                        ) : (
                          <span className={styles.pending}>En cours</span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.empty}>Aucun pari pour l’instant.</p>
              )
            ) : insurance.length ? (
              <ul className={styles.list}>
                {insurance.map((i) => {
                  const st = INS_STATUS[i.status] || INS_STATUS.active;
                  return (
                    <li key={i.id} className={styles.row}>
                      <div className={styles.rowLeft}>
                        <span className={styles.rowTitle}>Assurance {INS_TYPE[i.insurance_type] || i.insurance_type}</span>
                        <span className={styles.rowMeta}>{dateFR(i.purchased_at)}</span>
                        <span className={styles.rowSub}>
                          Mise {formatFCFA(i.bet_amount)} · Prime {formatFCFA(i.premium_amount)}
                        </span>
                      </div>
                      <div className={styles.rowRight}>
                        <span className={styles.amount}>{formatFCFA(i.coverage_amount)}</span>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className={styles.empty}>Aucune assurance pour l’instant.</p>
            )}
          </div>
        </section>

        {/* 04 · Responsible gaming */}
        <section className={styles.sec}>
          <Reveal as="div" variant="up" className={styles.secHead}>
            <span className={styles.secIndex}>04</span>
            <div>
              <h2 className={styles.secTitle}>La maîtrise.</h2>
              <p className={styles.secSub}>
                Vos limites, votre rythme. Des garde-fous que vous fixez vous-même — et que nous faisons
                respecter.
              </p>
            </div>
          </Reveal>
          <ResponsibleGaming />
        </section>
      </div>
    </main>
  );
}

function Figure({ label, value, note, tone, style }) {
  const cls = [styles.figureNum, tone ? styles[tone] : ''].filter(Boolean).join(' ');
  return (
    <div className={styles.figure} style={style}>
      <span className={styles.figureLabel}>{label}</span>
      <span className={cls}>{value}</span>
      {note && <span className={styles.figureNote}>{note}</span>}
    </div>
  );
}

function Row({ k, v, cls = '' }) {
  return (
    <div className={styles.kvRow}>
      <span className={styles.kvKey}>{k}</span>
      <span className={`${styles.kvVal} ${cls}`.trim()}>{v}</span>
    </div>
  );
}
