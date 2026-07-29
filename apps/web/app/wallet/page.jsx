'use client';
// Recharge — AURUM deposit + withdrawal screen (port of legacy RechargePage.tsx).
// Mobile-money first (MTN MoMo / Orange Money), FCFA, French-first. Reuses the
// AURUM component library + tokens; screen-specific styling lives in the module.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import { getSupabase } from '@/lib/supabase/client';
import { useLocale } from '@/hooks/useLocale';
import { formatMoney, formatAmount, depositMin, depositPresets } from '@/lib/locale';
import { formatDuration } from '@/lib/format';
import { Panel, Button, Tabs, Badge, Spinner, useToast } from '@/components/ui';
import { Reveal, CountUp } from '@/components/motion/Reveal';
import styles from './wallet.module.css';

const PROVIDERS = [
  { id: 'mtn', name: 'MTN MoMo', sub: 'Mobile Money', mono: 'MTN', accent: 'var(--pp-gold-hot)' },
  { id: 'orange', name: 'Orange Money', sub: 'Orange CM', mono: 'OM', accent: 'var(--pp-gold-deep)' },
];

const cleanPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  return d.startsWith('237') ? d.slice(3) : d;
};
const phoneValid = (p) => cleanPhone(p).length >= 9;

export default function RechargePage() {
  const { user, session, profile, loading } = useAuth();

  if (loading) {
    return (
      <div className={styles.gate}>
        <Spinner size="lg" />
        <span className="pp-muted">Chargement…</span>
      </div>
    );
  }

  if (!user) {
    return (
      <section className={`${styles.wrap} pp-atmos`}>
        <div className="pp-container">
          {/* The signed-out wallet used to be a headline, one line of copy and a
              login button on ~60% dead space — on the screen where money enters.
              It gave a player no reason to trust us with a deposit and no path
              other than "sign in". Now it answers the four questions someone
              actually has before paying (which rail, how little can I start
              with, how do I get money OUT, why should I believe the game) and
              offers the démo, which needs no account at all. Every claim below
              is grounded: the rails are the ones configured in the payment
              layer, 1 000 FCFA is PAYMENTS_MIN_DEPOSIT, and same-number
              withdrawal is the AML-safe design we actually implement. */}
          <div className={styles.gateGrid}>
            <div className={styles.gate}>
              <Reveal as="p" className="pp-eyebrow">Portefeuille</Reveal>
              <Reveal as="h1" variant="up" delay={70} className={styles.title}>
                Rechargez.<br />Encaissez.
              </Reveal>
              <Reveal as="p" delay={160} className={styles.sub}>
                Rechargez par Mobile Money, jouez, et retirez vos gains vers le même
                numéro. Votre solde reste le vôtre.
              </Reveal>
              <Reveal delay={250} className={styles.gateCtas}>
                <Link href="/auth" className="pp-btn pp-btn--gold pp-btn--lg">
                  Se connecter
                </Link>
                <Link href="/play" className="pp-btn pp-btn--ghost pp-btn--lg">
                  Essayer en démo →
                </Link>
              </Reveal>
              <Reveal as="p" delay={320} className={styles.gateNote}>
                La démo ne demande aucun compte et n’utilise pas d’argent réel.
              </Reveal>
            </div>

            <Reveal delay={200} className={styles.gateAside}>
              <div className={styles.gateRails}>
                <span className={styles.gateRailsLabel}>Moyens de paiement</span>
                <div className={styles.gateRailRow}>
                  <b>MTN MoMo</b>
                  <b>Orange Money</b>
                </div>
              </div>
              <dl className={styles.gateFacts}>
                <div>
                  <dt>Dépôt minimum</dt>
                  <dd>1 000 FCFA</dd>
                </div>
                <div>
                  <dt>Retrait</dt>
                  <dd>Vers votre propre numéro</dd>
                </div>
                <div>
                  <dt>Chaque tour</dt>
                  <dd>
                    <Link href="/fairness" className="pp-gold-text">Vérifiable par vous</Link>
                  </dd>
                </div>
                <div>
                  <dt>Âge requis</dt>
                  <dd>18 ans et plus</dd>
                </div>
              </dl>
            </Reveal>
          </div>
        </div>
      </section>
    );
  }

  return <RechargeInner user={user} session={session} profile={profile} />;
}

function RechargeInner({ user, session, profile }) {
  const toast = useToast();
  const loc = useLocale();
  const minDeposit = depositMin(loc);
  const [tab, setTab] = useState('deposit');
  const [balance, setBalance] = useState(Number(profile?.balance ?? 0));
  // Contexte de retrait : solde RETIRABLE, destination autorisée, éligibilité et
  // historique — tout vient du serveur. Le navigateur ne décide rien ici : il ne
  // connaît ni la part bonus bloquée, ni le numéro vers lequel un retrait a le
  // droit de partir. Un seul appel, partagé par le formulaire et l'historique,
  // pour qu'ils ne puissent jamais afficher deux vérités différentes.
  const [wd, setWd] = useState(null); // null = pas encore chargé
  const [wdError, setWdError] = useState(null);

  useEffect(() => {
    if (profile?.balance != null) setBalance(Number(profile.balance));
  }, [profile?.balance]);

  // pull a fresh balance from Supabase (used after a confirmed deposit)
  const refreshBalance = useCallback(async () => {
    const sb = getSupabase();
    if (!sb || !user?.id) return;
    const { data } = await sb.from('profiles').select('balance').eq('id', user.id).single();
    if (data?.balance != null) setBalance(Number(data.balance));
  }, [user?.id]);

  const authedPost = useCallback(
    async (path, body) => {
      const res = await fetch(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        /* non-JSON response */
      }
      if (!res.ok) {
        const err = new Error(data?.error || `Erreur ${res.status}`);
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    },
    [session?.access_token]
  );

  const loadWithdrawContext = useCallback(async () => {
    if (!session?.access_token) return;
    try {
      const res = await fetch('/api/payments/withdraw', {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `Erreur ${res.status}`);
      setWd(data);
      setWdError(null);
    } catch (err) {
      // Pas de faux zéro : si on n'a pas pu lire, on le dit.
      setWd(null);
      setWdError(err.message || 'Contexte de retrait indisponible.');
    }
  }, [session?.access_token]);

  useEffect(() => {
    loadWithdrawContext();
  }, [loadWithdrawContext]);

  const afterMoneyMoved = useCallback(async () => {
    await Promise.all([refreshBalance(), loadWithdrawContext()]);
  }, [refreshBalance, loadWithdrawContext]);

  return (
    <section className={`${styles.wrap} pp-atmos`}>
      <div className="pp-container">
        <div className={styles.grid}>
          {/* ── Editorial rail — masthead + monumental balance + trust ── */}
          <aside className={styles.rail}>
            <div className={styles.railHead}>
              <Reveal as="p" className="pp-eyebrow">Portefeuille</Reveal>
              <Reveal as="h1" variant="up" delay={70} className={styles.title}>
                Rechargez.
                <br />
                Jouez.
                <br />
                <span className="pp-gold-text">Encaissez.</span>
              </Reveal>
              <Reveal as="p" delay={160} className={styles.sub}>
                Dépôts et retraits par MTN Mobile Money et Orange Money. Montants en FCFA, transferts sécurisés.
              </Reveal>
            </div>

            <Reveal as="div" variant="up" delay={120} className={styles.balance} aria-label="Solde du compte">
              <span className={styles.balanceLabel}>Solde disponible</span>
              <div className={styles.balanceValue}>
                <CountUp as="span" className="pp-mono" value={balance} duration={1500} format={(v) => formatAmount(v, loc)} />
                <span className={styles.balanceUnit}>{loc.symbol}</span>
              </div>
            </Reveal>

            <Reveal as="div" variant="stagger" className={styles.notes}>
              <p className={styles.note} style={{ '--i': 0 }}>
                <span className={styles.noteMark} aria-hidden="true">
                  01
                </span>
                <span>
                  Dépôt minimum <b>{formatMoney(minDeposit, loc)}</b>. Vous recevez une invite sur votre téléphone pour
                  confirmer le paiement.
                </span>
              </p>
              <p className={styles.note} style={{ '--i': 1 }}>
                <span className={styles.noteMark} aria-hidden="true">
                  02
                </span>
                <span>
                  Passerelles sécurisées. Jeu <b>vérifiable</b> et transparent — réservé aux <b>18 ans et plus</b>.
                </span>
              </p>
            </Reveal>
          </aside>

          {/* ── Transaction module + historique des retraits ── */}
          <div className={styles.modules}>
            <Reveal as="div" variant="up" delay={80} className={styles.module}>
              <Tabs
                full
                value={tab}
                onChange={setTab}
                ariaLabel="Dépôt ou retrait"
                items={[
                  { value: 'deposit', label: 'Dépôt' },
                  { value: 'withdraw', label: 'Retrait' },
                ]}
              />

              {tab === 'deposit' ? (
                <DepositForm
                  user={user}
                  balance={balance}
                  authedPost={authedPost}
                  refreshBalance={afterMoneyMoved}
                  toast={toast}
                  loc={loc}
                />
              ) : (
                <WithdrawForm
                  ctx={wd}
                  ctxError={wdError}
                  authedPost={authedPost}
                  toast={toast}
                  loc={loc}
                  onSettled={afterMoneyMoved}
                />
              )}
            </Reveal>

            <WithdrawalHistory ctx={wd} ctxError={wdError} authedPost={authedPost} toast={toast} loc={loc} />
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ Deposit */
function DepositForm({ user, balance, authedPost, refreshBalance, toast, loc }) {
  const [provider, setProvider] = useState('mtn');
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [view, setView] = useState('form'); // form | pending | success
  const [pending, setPending] = useState(null); // {reference, amount}
  const [credited, setCredited] = useState(0);
  const pollRef = useRef(null);
  const editedRef = useRef(false); // user touched the amount → stop seeding the locale default

  const minDeposit = depositMin(loc);
  const presets = depositPresets(loc);
  const setAmountEdited = useCallback((v) => {
    editedRef.current = true;
    setAmount(v);
  }, []);

  // ?amount= wins; otherwise seed the purchasing-power A/B default recharge.
  useEffect(() => {
    if (typeof window === 'undefined' || editedRef.current) return;
    const preset = new URLSearchParams(window.location.search).get('amount');
    if (preset && /^\d+$/.test(preset)) {
      setAmount(preset);
      return;
    }
    const def = loc.abVariant === 'B' ? (presets[1] ?? presets[0]) : presets[0];
    if (def != null) setAmount(String(def));
  }, [loc.country, loc.abVariant]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => clearInterval(pollRef.current), []);

  const numAmount = parseInt(amount, 10) || 0;
  const providerMeta = PROVIDERS.find((p) => p.id === provider) || PROVIDERS[0];

  const validate = () => {
    if (numAmount < minDeposit) return `Le dépôt minimum est de ${formatMoney(minDeposit, loc)}.`;
    if (!phoneValid(phone)) return 'Entrez un numéro Mobile Money valide (9 chiffres).';
    return null;
  };

  // Poll the pending payment: RLS lets a user read their own payment_transactions.
  const startPolling = useCallback(
    (reference) => {
      const sb = getSupabase();
      if (!sb) return; // no backend to poll — stays pending (honest)
      let tries = 0;
      clearInterval(pollRef.current);
      pollRef.current = setInterval(async () => {
        tries += 1;
        const { data } = await sb
          .from('payment_transactions')
          .select('status, amount')
          .eq('id', reference)
          .single();
        if (data?.status === 'success') {
          clearInterval(pollRef.current);
          setCredited(Number(data.amount));
          setView('success');
          refreshBalance();
          toast.success('Dépôt confirmé !');
        } else if (data?.status === 'failed' || data?.status === 'cancelled') {
          clearInterval(pollRef.current);
          setView('form');
          setError('Le paiement a été refusé ou annulé. Réessayez.');
          toast.error('Paiement non abouti.');
        } else if (tries >= 20) {
          clearInterval(pollRef.current); // ~60s: leave it pending, user can re-check
        }
      }, 3000);
    },
    [refreshBalance, toast]
  );

  const submit = async (e) => {
    e.preventDefault();
    const v = validate();
    setError(v);
    if (v) return;
    setSubmitting(true);
    try {
      const res = await authedPost('/api/payments/deposit', {
        provider,
        amount: numAmount,
        phone: cleanPhone(phone),
      });
      const reference = res?.reference ?? res?.transactionId;
      if (res?.status === 'success') {
        setCredited(numAmount);
        setView('success');
        refreshBalance();
        toast.success('Dépôt confirmé !');
      } else {
        setPending({ reference, amount: numAmount });
        setView('pending');
        toast.info('Confirmez le paiement sur votre téléphone.');
        if (reference) startPolling(reference);
      }
    } catch (err) {
      setError(err.message || 'Le dépôt a échoué. Réessayez.');
      toast.error(err.message || 'Le dépôt a échoué.');
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    clearInterval(pollRef.current);
    setView('form');
    setPending(null);
    setAmount('');
    setPhone('');
    setError(null);
  };

  if (view === 'pending') {
    return (
      <Panel>
        <div className={styles.state}>
          <div className={`${styles.statePulse} ${styles.pendingRing}`} aria-hidden="true" />
          <Badge tone="gold" dot>
            En attente
          </Badge>
          <h2 className={styles.stateTitle}>Confirmez sur votre téléphone</h2>
          <p className={styles.stateText}>
            Une demande de <b className="pp-mono">{formatMoney(pending?.amount, loc)}</b> via {providerMeta.name} a été
            envoyée au <b className="pp-mono">{cleanPhone(phone)}</b>. Validez l’invite (code {providerMeta.mono}) pour
            créditer votre solde.
          </p>
          {pending?.reference && <p className={styles.ref}>Réf. {pending.reference}</p>}
          <div className={styles.stateActions}>
            <Button variant="ghost" onClick={reset}>
              Annuler
            </Button>
          </div>
        </div>
      </Panel>
    );
  }

  if (view === 'success') {
    return (
      <Panel>
        <div className={styles.state}>
          <div className={`${styles.statePulse} ${styles.successMark}`} aria-hidden="true">
            ✓
          </div>
          <Badge tone="mint" dot>
            Dépôt confirmé
          </Badge>
          <div className={styles.stateBig}>+{formatMoney(credited, loc)}</div>
          <p className={styles.stateText}>
            Votre solde est maintenant de <b className="pp-mono">{formatMoney(balance, loc)}</b>.
          </p>
          <div className={styles.stateActions}>
            <Link href="/play" className="pp-btn pp-btn--mint">
              Jouer maintenant
            </Link>
            <Button variant="ghost" onClick={reset}>
              Nouveau dépôt
            </Button>
          </div>
        </div>
      </Panel>
    );
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <AmountField
        id="dep-amount"
        label="Montant à recharger"
        amount={amount}
        setAmount={setAmountEdited}
        invalid={!!(error && numAmount < minDeposit)}
        loc={loc}
        presets={presets}
      />

      <ProviderSelect provider={provider} setProvider={setProvider} legend="Opérateur" />

      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="dep-phone">
          Numéro Mobile Money
        </label>
        <div className={`${styles.phoneRow} ${error && !phoneValid(phone) ? styles.phoneRowInvalid : ''}`}>
          <span className={styles.phonePrefix}>+237</span>
          <input
            id="dep-phone"
            className={styles.phoneInput}
            type="tel"
            inputMode="tel"
            placeholder="6 77 12 34 56"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
        <span className={styles.hint}>Vous recevrez une invite de paiement sur ce numéro.</span>
      </div>

      {error && (
        <span className={styles.errorLine} role="alert">
          {error}
        </span>
      )}

      <div className={styles.footer}>
        <div className={styles.summary}>
          <span className={styles.summaryLabel}>Vous rechargez</span>
          <span className={styles.summaryValue}>{formatMoney(numAmount, loc)}</span>
        </div>
        <Button type="submit" variant="gold" size="lg" block loading={submitting} disabled={numAmount < minDeposit}>
          {submitting ? 'Traitement…' : `Recharger ${formatMoney(numAmount, loc)}`}
        </Button>
      </div>
    </form>
  );
}

/* ---------------------------------------- Shared: big editorial amount field */
function AmountField({ id, label, amount, setAmount, invalid, loc, presets = [], children }) {
  return (
    <div className={styles.amountField}>
      <div className={styles.amountTop}>
        <label className={styles.fieldLabel} htmlFor={id}>
          {label}
        </label>
        {children}
      </div>
      <div className={`${styles.amountBox} ${invalid ? styles.amountBoxInvalid : ''}`}>
        <input
          id={id}
          className={styles.amountInput}
          inputMode="numeric"
          placeholder="0"
          value={amount ? formatAmount(amount, loc) : ''}
          onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
        />
        <span className={styles.amountUnit}>{loc.symbol}</span>
      </div>
      <div className={styles.quicks}>
        {presets.map((q) => (
          <button
            type="button"
            key={q}
            className={`${styles.chip} ${(parseInt(amount, 10) || 0) === q ? styles.chipActive : ''}`}
            onClick={() => setAmount(String(q))}
          >
            {formatAmount(q, loc)}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------- Shared: hairline provider selector */
function ProviderSelect({ provider, setProvider, legend }) {
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel}>{legend}</span>
      <div className={styles.providers}>
        {PROVIDERS.map((p) => {
          const active = p.id === provider;
          return (
            <button
              type="button"
              key={p.id}
              className={`${styles.provider} ${active ? styles.providerActive : ''}`}
              style={{ '--rc-accent': p.accent }}
              aria-pressed={active}
              onClick={() => setProvider(p.id)}
            >
              <span className={styles.providerMono} aria-hidden="true">
                {p.mono}
              </span>
              <span className={styles.providerText}>
                <span className={styles.providerName}>{p.name}</span>
                <span className={styles.providerSub}>{p.sub}</span>
              </span>
              <span className={styles.providerDot} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------- Receipts: mint then open */
// ============================================================================
// LE REÇU — la preuve que le joueur emporte.
//
// Sur ce marché, la seule chose qu'un joueur ne peut pas vérifier avant de
// déposer, c'est que l'argent RESSORT. Aucune promesse sur notre propre site ne
// répond à ça : tous les sites morts avaient l'air honnêtes jusqu'au jour où les
// retraits se sont arrêtés. La réponse est un document que le joueur possède et
// qu'il envoie lui-même — référence, date, DÉLAI, clé vérifiable par n'importe
// qui. Et JAMAIS de montant : « payé en 6 minutes » est une preuve, « payé
// 45 000 FCFA » est une cible peinte sur le dos du joueur dans un groupe de 200
// personnes (et, pour nous, une somme datée publiée avant licence).
//
// La clé est signée par le serveur : on la demande à /api/receipt/mint, on
// n'invente rien côté client — un reçu qu'on pourrait fabriquer dans le
// navigateur ne prouverait rien du tout.
// ============================================================================
function useReceiptOpener(authedPost, toast) {
  const router = useRouter();
  const [busy, setBusy] = useState(null);

  const open = useCallback(
    async (reference) => {
      if (!reference) return;
      setBusy(String(reference));
      try {
        const r = await authedPost('/api/receipt/mint', { reference });
        if (!r?.ref || !r?.key) throw new Error('Reçu indisponible pour l’instant.');
        router.push(`/recu/${r.ref}?h=${r.key}`);
      } catch (err) {
        toast.error(err.message || 'Reçu indisponible pour l’instant.');
        setBusy(null);
      }
    },
    [authedPost, router, toast]
  );

  return { open, busy };
}


/* ------------------------------------------------- Withdrawal history + receipts */
// L'historique lit le MÊME contexte serveur que le formulaire. Il ne recalcule
// aucun état à partir du navigateur : un statut est ce que le serveur dit qu'il
// est. Et un retrait qui n'est pas encore payé n'affiche pas de délai — pas de
// tiret, pas de faux chiffre : « en cours » est la vérité.
const WD_STATUS = {
  success: { label: 'Payé', tone: 'mint' },
  processing: { label: 'En cours', tone: 'gold' },
  pending: { label: 'Enregistré', tone: 'gold' },
  failed: { label: 'Échoué — remboursé', tone: 'default' },
  cancelled: { label: 'Annulé', tone: 'default' },
};

function histDate(d) {
  try {
    return new Date(d).toLocaleString('fr-CM', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function WithdrawalHistory({ ctx, ctxError, authedPost, toast, loc }) {
  const { open, busy } = useReceiptOpener(authedPost, toast);
  const rows = ctx?.history ?? null;

  return (
    <Reveal as="section" variant="up" delay={140} className={styles.history}>
      <div className={styles.historyHead}>
        <h2 className={styles.historyTitle}>Vos retraits</h2>
        <p className={styles.historySub}>
          Chaque retrait payé produit un reçu que vous pouvez partager. Il montre
          le délai, jamais le montant.
        </p>
      </div>

      {ctxError ? (
        <p className={styles.historyEmpty}>
          Historique momentanément indisponible. Rechargez la page — vos retraits
          et votre solde ne sont pas affectés.
        </p>
      ) : rows === null ? (
        <div className={styles.historyLoading}>
          <Spinner />
        </div>
      ) : rows.length === 0 ? (
        // Aucun retrait : on le dit franchement. Pas de faux délai, pas de
        // « — » : la première preuve de paiement de PillarPayout n'existe pas
        // encore, et c'est une invitation, pas une gêne.
        <p className={styles.historyEmpty}>
          Aucun retrait pour l’instant. Le premier que vous encaisserez vous
          donnera un reçu vérifiable — <b>soyez le premier à le montrer</b>.
        </p>
      ) : (
        <ul className={styles.histList}>
          {rows.map((r) => {
            const st = WD_STATUS[r.status] || WD_STATUS.pending;
            const paid = r.status === 'success';
            return (
              <li key={r.id} className={styles.histRow}>
                <div className={styles.histLeft}>
                  <span className={styles.histAmount}>{formatMoney(r.amount, loc)}</span>
                  <span className={styles.histMeta}>
                    {histDate(r.createdAt)}
                    {paid && Number.isFinite(r.durationMs) ? ` · payé en ${formatDuration(r.durationMs)}` : ''}
                  </span>
                  {r.failureReason && <span className={styles.histReason}>{r.failureReason}</span>}
                </div>
                <div className={styles.histRight}>
                  <Badge tone={st.tone} dot={st.tone !== 'default'}>
                    {st.label}
                  </Badge>
                  {paid && (
                    <button
                      type="button"
                      className={styles.receiptBtn}
                      onClick={() => open(r.id)}
                      disabled={busy === String(r.id)}
                    >
                      {busy === String(r.id) ? 'Ouverture…' : 'Reçu →'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Reveal>
  );
}

/* --------------------------------------------------------------- Withdrawal */
// ============================================================================
// LE RETRAIT — trois principes qui expliquent tout ce qui suit.
//
// 1. LE NUMÉRO N'EST PAS UN CHAMP. Le joueur ne tape pas de destinataire : on
//    paie le numéro Mobile Money depuis lequel il a lui-même déposé. C'est la
//    règle du même-numéro (AML : les fonds retournent à leur source), c'est la
//    protection contre un compte volé qui viderait le solde vers un inconnu, et
//    c'est la fin des fautes de frappe irréversibles. L'écran AFFICHE la
//    destination ; il ne la demande pas.
//
// 2. LE SOLDE MONTRÉ ICI EST LE SOLDE RETIRABLE. Pas le solde total. Un bonus
//    non misé n'est pas de l'argent : le proposer au retrait puis refuser, ou
//    pire l'annuler en silence, est exactement ce qui fait dire « ils volent ».
//    On affiche le retirable, on nomme le bonus bloqué, et si le retrait doit
//    l'annuler, le joueur voit le chiffre exact AVANT de confirmer.
//
// 3. UNE ÉTAPE DE CONFIRMATION. Un virement est irréversible. On récapitule
//    montant + destination + conséquence, et c'est ce bouton-là qui engage.
// ============================================================================

const WD_BLOCK = {
  no_destination: {
    title: 'Déposez d’abord depuis votre numéro',
    text: 'Les retraits partent vers le numéro Mobile Money depuis lequel vous avez déposé — c’est ce qui garantit que votre argent ne peut aller qu’à vous. Faites un premier dépôt et ce numéro deviendra votre destination.',
  },
  unknown_operator: {
    title: 'Opérateur non reconnu',
    text: 'Nous n’arrivons pas à rattacher votre numéro à MTN ou Orange. Contactez le support : nous le corrigeons manuellement, votre solde reste intact.',
  },
  no_real_bet: {
    title: 'Placez d’abord une mise réelle',
    text: 'Un retrait exige au moins une mise jouée avec de l’argent réel. C’est ce qui empêche d’encaisser un bonus sans jamais jouer.',
    cta: { href: '/play', label: 'Aller au jeu' },
  },
  kyc_required: {
    title: 'Vérification d’identité requise',
    text: 'La réglementation impose de vérifier votre identité avant tout paiement. Contactez le support pour lancer la vérification.',
  },
  account_blocked: {
    title: 'Compte suspendu',
    text: 'Les retraits sont bloqués sur ce compte. Contactez le support.',
  },
  below_min: {
    title: 'Solde retirable trop faible',
    text: null, // rempli dynamiquement : les chiffres réels valent mieux qu'une phrase
  },
  unavailable: {
    title: 'Retraits momentanément indisponibles',
    text: 'Nous n’avons pas pu lire votre solde de façon fiable. Plutôt que d’afficher un chiffre approximatif, nous préférons ne rien afficher. Réessayez dans un instant.',
  },
};

function WithdrawForm({ ctx, ctxError, authedPost, toast, loc, onSettled }) {
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState('form'); // form | confirm | done
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(null); // {reference, amount, status, message, error}
  const idemRef = useRef(null);
  const { open: openReceipt, busy: receiptBusy } = useReceiptOpener(authedPost, toast);

  const withdrawable = Number(ctx?.withdrawable ?? 0);
  const bonusLocked = Number(ctx?.bonusLocked ?? 0);
  const min = Number(ctx?.min ?? 1000);
  const numAmount = parseInt(amount, 10) || 0;

  // Montants proposés : jamais au-dessus du retirable. Proposer un raccourci qui
  // sera refusé une seconde plus tard est une petite trahison répétée.
  const presets = depositPresets(loc).filter((p) => p <= withdrawable);

  const reset = useCallback(() => {
    idemRef.current = null;
    setStep('form');
    setAmount('');
    setError(null);
    setDone(null);
  }, []);

  /* ------------------------------------------------- états non-formulaire */
  if (ctxError) {
    return (
      <Panel>
        <div className={styles.state}>
          <Badge tone="default">Indisponible</Badge>
          <h2 className={styles.stateTitle}>Retraits momentanément indisponibles</h2>
          <p className={styles.stateText}>{ctxError}</p>
        </div>
      </Panel>
    );
  }

  if (!ctx) {
    return (
      <Panel>
        <div className={styles.historyLoading}>
          <Spinner />
        </div>
      </Panel>
    );
  }

  if (step === 'done' && done) {
    const paid = done.status === 'success';
    const failed = done.status === 'failed';
    return (
      <Panel>
        <div className={styles.state}>
          <div
            className={`${styles.statePulse} ${paid ? styles.successMark : styles.pendingRing}`}
            aria-hidden="true"
          >
            {paid ? '✓' : ''}
          </div>
          <Badge tone={paid ? 'mint' : failed ? 'default' : 'gold'} dot={!failed}>
            {paid ? 'Retrait payé' : failed ? 'Retrait échoué' : 'En traitement'}
          </Badge>
          <h2 className={styles.stateTitle}>
            {paid ? 'Argent envoyé' : failed ? 'Le transfert n’a pas abouti' : 'Demande enregistrée'}
          </h2>
          <p className={styles.stateText}>
            {paid ? (
              <>
                <b className="pp-mono">{formatMoney(done.amount, loc)}</b> ont été envoyés vers{' '}
                {done.destinationLabel} (<b className="pp-mono">{done.destination}</b>). Un reçu vérifiable
                a été émis — il indique le délai, jamais le montant.
              </>
            ) : failed ? (
              <>
                {done.error} Votre solde a été recrédité de{' '}
                <b className="pp-mono">{formatMoney(done.amount, loc)}</b>.
              </>
            ) : (
              <>
                Votre retrait de <b className="pp-mono">{formatMoney(done.amount, loc)}</b> vers{' '}
                {done.destinationLabel} (<b className="pp-mono">{done.destination}</b>) est en cours. Le
                montant est déjà réservé : il part vers votre téléphone, ou il vous est rendu. Le statut
                s’affiche ci-dessous.
              </>
            )}
          </p>
          {done.reference && <p className={styles.ref}>Réf. {done.reference}</p>}
          <div className={styles.stateActions}>
            {paid && (
              <Button
                variant="gold"
                onClick={() => openReceipt(done.reference)}
                loading={receiptBusy === String(done.reference)}
              >
                Voir mon reçu
              </Button>
            )}
            <Button variant="ghost" onClick={reset}>
              Retour
            </Button>
          </div>
        </div>
      </Panel>
    );
  }

  // Un retrait déjà en vol : on ne propose pas d'en lancer un second. Une seule
  // demande ouverte à la fois — c'est aussi ce que le serveur impose.
  if (ctx.openRequest) {
    const o = ctx.openRequest;
    return (
      <Panel>
        <div className={styles.state}>
          <div className={`${styles.statePulse} ${styles.pendingRing}`} aria-hidden="true" />
          <Badge tone="gold" dot>
            En cours
          </Badge>
          <h2 className={styles.stateTitle}>Un retrait est en cours</h2>
          <p className={styles.stateText}>
            Votre demande de <b className="pp-mono">{formatMoney(o.amount, loc)}</b> du {histDate(o.createdAt)}{' '}
            est en traitement. Un seul retrait à la fois : dès qu’il est payé (ou remboursé), vous pouvez en
            demander un autre.
          </p>
          <p className={styles.ref}>Réf. {o.id}</p>
          <div className={styles.stateActions}>
            <Button variant="ghost" onClick={onSettled}>
              Actualiser
            </Button>
          </div>
        </div>
      </Panel>
    );
  }

  if (ctx.reason) {
    const block = WD_BLOCK[ctx.reason] || WD_BLOCK.unavailable;
    const text =
      ctx.reason === 'below_min'
        ? `Le retrait minimum est de ${formatMoney(min, loc)}. Votre solde retirable est de ${formatMoney(
            withdrawable,
            loc
          )}${bonusLocked > 0 ? `, plus ${formatMoney(bonusLocked, loc)} de bonus encore bloqués (mise 3x non atteinte).` : '.'}`
        : block.text;
    return (
      <Panel>
        <div className={styles.state}>
          <Badge tone="default">Retrait indisponible</Badge>
          <h2 className={styles.stateTitle}>{block.title}</h2>
          <p className={styles.stateText}>{text}</p>
          {block.cta && (
            <div className={styles.stateActions}>
              <Link href={block.cta.href} className="pp-btn pp-btn--gold">
                {block.cta.label}
              </Link>
            </div>
          )}
        </div>
      </Panel>
    );
  }

  const dest = ctx.destination;

  /* --------------------------------------------------------------- confirm */
  const submit = async () => {
    setSubmitting(true);
    setError(null);
    // Une clé par intention, pas par clic : un double-tap, un renvoi sur 3G
    // capricieuse ou un retour arrière réutilisent la MÊME clé, et le serveur
    // rend la première demande au lieu de débiter deux fois.
    if (!idemRef.current) {
      idemRef.current =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `wd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    try {
      const res = await authedPost('/api/payments/withdraw', {
        amount: numAmount,
        idempotencyKey: idemRef.current,
        acceptBonusForfeit: bonusLocked > 0,
      });
      setDone({
        reference: res?.reference ?? res?.transactionId,
        amount: Number(res?.amount ?? numAmount),
        status: res?.status || 'processing',
        destination: res?.destination || dest?.masked,
        destinationLabel: res?.destinationLabel || dest?.label,
      });
      setStep('done');
      toast.success(res?.status === 'success' ? 'Retrait payé.' : 'Demande de retrait enregistrée.');
    } catch (err) {
      const code = err?.data?.code;
      if (code === 'withdrawal_in_progress') {
        toast.info('Un retrait est déjà en cours.');
        setStep('form');
      } else if (err?.data?.status === 'failed') {
        // Refus opérateur : l'argent est revenu. On le montre comme un état, pas
        // comme une erreur rouge sans suite.
        setDone({
          reference: err.data.reference,
          amount: Number(err.data.amount ?? numAmount),
          status: 'failed',
          error: err.message,
          destination: dest?.masked,
          destinationLabel: dest?.label,
        });
        setStep('done');
      } else {
        setError(err.message || 'La demande a échoué. Réessayez.');
        setStep('form');
      }
      toast.error(err.message || 'La demande a échoué.');
    } finally {
      setSubmitting(false);
      onSettled?.();
    }
  };

  if (step === 'confirm') {
    return (
      <Panel>
        <div className={styles.confirm}>
          <p className="pp-eyebrow">Dernière étape</p>
          <h2 className={styles.stateTitle}>Confirmer le retrait</h2>

          <dl className={styles.confirmList}>
            <div className={styles.confirmRow}>
              <dt>Montant</dt>
              <dd className="pp-mono">{formatMoney(numAmount, loc)}</dd>
            </div>
            <div className={styles.confirmRow}>
              <dt>Vers</dt>
              <dd>
                {dest.label} · <span className="pp-mono">{dest.masked}</span>
              </dd>
            </div>
            <div className={styles.confirmRow}>
              <dt>Solde retirable après</dt>
              <dd className="pp-mono">{formatMoney(Math.max(0, withdrawable - numAmount), loc)}</dd>
            </div>
          </dl>

          {bonusLocked > 0 && (
            <p className={styles.warn} role="alert">
              En confirmant, vous <b>annulez {formatMoney(bonusLocked, loc)} de bonus</b> non misés. Un bonus
              devient de l’argent réel après 3x de mise ; retirer avant l’annule. Votre argent réel n’est pas
              concerné.
            </p>
          )}

          <p className={styles.hint}>
            Le virement est irréversible et part vers votre propre numéro — vous ne pouvez pas désigner un
            autre destinataire.
          </p>

          {error && (
            <span className={styles.errorLine} role="alert">
              {error}
            </span>
          )}

          <div className={styles.confirmActions}>
            <Button variant="gold" size="lg" block loading={submitting} onClick={submit}>
              {submitting ? 'Envoi…' : `Confirmer ${formatMoney(numAmount, loc)}`}
            </Button>
            <Button variant="ghost" block onClick={() => setStep('form')} disabled={submitting}>
              Modifier
            </Button>
          </div>
        </div>
      </Panel>
    );
  }

  /* ------------------------------------------------------------------ form */
  const localError =
    numAmount > 0 && numAmount < min
      ? `Le retrait minimum est de ${formatMoney(min, loc)}.`
      : numAmount > withdrawable
        ? `Vous pouvez retirer jusqu’à ${formatMoney(withdrawable, loc)}.`
        : null;

  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (localError || numAmount < min) {
          setError(localError);
          return;
        }
        setError(null);
        idemRef.current = null; // nouvelle intention → nouvelle clé
        setStep('confirm');
      }}
    >
      <AmountField
        id="wd-amount"
        label="Montant à retirer"
        amount={amount}
        setAmount={setAmount}
        invalid={Boolean(localError)}
        loc={loc}
        presets={presets}
      >
        <button
          type="button"
          className={styles.maxBtn}
          onClick={() => setAmount(String(Math.floor(withdrawable)))}
        >
          Tout retirer · {formatMoney(withdrawable, loc)}
        </button>
      </AmountField>

      {/* La destination : affichée, verrouillée, expliquée. Pas un champ. */}
      <div className={styles.field}>
        <span className={styles.fieldLabel}>Vers votre numéro</span>
        <div className={styles.destCard}>
          <span className={styles.destMono} aria-hidden="true">
            {dest.gateway === 'orange' ? 'OM' : 'MTN'}
          </span>
          <span className={styles.destText}>
            <span className={styles.destName}>{dest.label}</span>
            <span className={`${styles.destNumber} pp-mono`}>+237 {dest.masked}</span>
          </span>
          <span className={styles.destLock} aria-hidden="true">
            🔒
          </span>
        </div>
        <span className={styles.hint}>
          {dest.source === 'funding'
            ? 'C’est le numéro depuis lequel vous avez déposé. Les retraits ne peuvent partir que vers lui — personne, pas même quelqu’un qui vous volerait votre session, ne peut envoyer votre argent ailleurs.'
            : 'C’est le numéro vérifié par SMS à votre inscription. Les retraits ne peuvent partir que vers lui.'}
        </span>
      </div>

      {bonusLocked > 0 && (
        <p className={styles.warn}>
          <b>{formatMoney(bonusLocked, loc)}</b> de bonus sont encore bloqués (mise 3x non atteinte) et ne
          sont pas retirables. Un retrait maintenant les annulerait.
        </p>
      )}

      {(error || localError) && (
        <span className={styles.errorLine} role="alert">
          {error || localError}
        </span>
      )}

      <div className={styles.footer}>
        <div className={styles.summary}>
          <span className={styles.summaryLabel}>Solde retirable</span>
          <span className={styles.summaryValue}>{formatMoney(withdrawable, loc)}</span>
        </div>
        <Button
          type="submit"
          variant="gold"
          size="lg"
          block
          disabled={numAmount < min || numAmount > withdrawable}
        >
          Continuer
        </Button>
      </div>
    </form>
  );
}
