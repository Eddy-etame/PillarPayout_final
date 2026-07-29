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
  // Bump après chaque demande de retrait : l'historique (et donc le reçu) doit
  // apparaître sans que le joueur ait à recharger la page.
  const [historyTick, setHistoryTick] = useState(0);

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
      if (!res.ok) throw new Error(data?.error || `Erreur ${res.status}`);
      return data;
    },
    [session?.access_token]
  );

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
                  refreshBalance={refreshBalance}
                  toast={toast}
                  loc={loc}
                />
              ) : (
                <WithdrawForm
                  balance={balance}
                  authedPost={authedPost}
                  toast={toast}
                  loc={loc}
                  onRequested={() => setHistoryTick((t) => t + 1)}
                />
              )}
            </Reveal>

            <WithdrawalHistory user={user} authedPost={authedPost} toast={toast} loc={loc} tick={historyTick} />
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
const WD_STATUS = {
  success: { label: 'Payé', tone: 'mint' },
  processing: { label: 'En cours', tone: 'gold' },
  pending: { label: 'En attente', tone: 'gold' },
  failed: { label: 'Échoué', tone: 'default' },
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

function WithdrawalHistory({ user, authedPost, toast, loc, tick }) {
  const [rows, setRows] = useState(null); // null = pas encore chargé
  const { open, busy } = useReceiptOpener(authedPost, toast);

  useEffect(() => {
    const sb = getSupabase();
    if (!sb || !user?.id) {
      setRows([]);
      return undefined;
    }
    let alive = true;
    sb.from('payment_transactions')
      .select('id, amount, status, created_at, updated_at')
      .eq('user_id', user.id)
      .eq('direction', 'withdrawal')
      .order('created_at', { ascending: false })
      .limit(12)
      .then(({ data }) => {
        if (alive) setRows(data || []);
      });
    return () => {
      alive = false;
    };
  }, [user?.id, tick]);

  return (
    <Reveal as="section" variant="up" delay={140} className={styles.history}>
      <div className={styles.historyHead}>
        <h2 className={styles.historyTitle}>Vos retraits</h2>
        <p className={styles.historySub}>
          Chaque retrait payé produit un reçu que vous pouvez partager. Il montre
          le délai, jamais le montant.
        </p>
      </div>

      {rows === null ? (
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
            const ms = paid ? Date.parse(r.updated_at) - Date.parse(r.created_at) : 0;
            return (
              <li key={r.id} className={styles.histRow}>
                <div className={styles.histLeft}>
                  <span className={styles.histAmount}>{formatMoney(r.amount, loc)}</span>
                  <span className={styles.histMeta}>
                    {histDate(r.created_at)}
                    {paid && Number.isFinite(ms) ? ` · traité en ${formatDuration(ms)}` : ''}
                  </span>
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
function WithdrawForm({ balance, authedPost, toast, loc, onRequested }) {
  const [provider, setProvider] = useState('mtn');
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(null); // {reference, amount, status}
  const { open: openReceipt, busy: receiptBusy } = useReceiptOpener(authedPost, toast);

  const minWithdraw = depositMin(loc);
  const presets = depositPresets(loc);
  const numAmount = parseInt(amount, 10) || 0;
  const providerMeta = PROVIDERS.find((p) => p.id === provider) || PROVIDERS[0];

  const validate = () => {
    if (numAmount < minWithdraw) return `Le retrait minimum est de ${formatMoney(minWithdraw, loc)}.`;
    if (numAmount > balance) return 'Solde insuffisant pour ce retrait.';
    if (!phoneValid(phone)) return 'Entrez un numéro Mobile Money valide (9 chiffres).';
    return null;
  };

  const submit = async (e) => {
    e.preventDefault();
    const v = validate();
    setError(v);
    if (v) return;
    setSubmitting(true);
    try {
      const res = await authedPost('/api/payments/withdraw', {
        provider,
        amount: numAmount,
        phone: cleanPhone(phone),
      });
      setDone({
        reference: res?.reference ?? res?.transactionId,
        amount: numAmount,
        status: res?.status || 'processing',
      });
      onRequested?.();
      toast.success('Demande de retrait envoyée.');
    } catch (err) {
      setError(err.message || 'La demande a échoué. Réessayez.');
      toast.error(err.message || 'La demande a échoué.');
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setDone(null);
    setAmount('');
    setPhone('');
    setError(null);
  };

  if (done) {
    // Payé immédiatement → le reçu existe déjà. C'est LE moment où le joueur a
    // envie de le montrer : proposer la preuve ici, pas trois écrans plus loin.
    const paid = done.status === 'success';
    return (
      <Panel>
        <div className={styles.state}>
          <div
            className={`${styles.statePulse} ${paid ? styles.successMark : styles.pendingRing}`}
            aria-hidden="true"
          >
            {paid ? '✓' : ''}
          </div>
          <Badge tone={paid ? 'mint' : 'gold'} dot>
            {paid ? 'Retrait payé' : 'En traitement'}
          </Badge>
          <h2 className={styles.stateTitle}>{paid ? 'Argent envoyé' : 'Demande envoyée'}</h2>
          <p className={styles.stateText}>
            Votre retrait de <b className="pp-mono">{formatMoney(done.amount, loc)}</b> vers {providerMeta.name} (
            <b className="pp-mono">{cleanPhone(phone)}</b>){' '}
            {paid
              ? 'a été envoyé. Un reçu vérifiable a été émis — il indique le délai, jamais le montant.'
              : 'est en cours de traitement. Vous serez crédité après validation.'}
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
              Nouvelle demande
            </Button>
          </div>
        </div>
      </Panel>
    );
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <AmountField
        id="wd-amount"
        label="Montant à retirer"
        amount={amount}
        setAmount={setAmount}
        invalid={!!(error && (numAmount < minWithdraw || numAmount > balance))}
        loc={loc}
        presets={presets}
      >
        <button type="button" className={styles.maxBtn} onClick={() => setAmount(String(Math.floor(balance)))}>
          Tout retirer · {formatMoney(balance, loc)}
        </button>
      </AmountField>

      <ProviderSelect provider={provider} setProvider={setProvider} legend="Recevoir sur" />

      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="wd-phone">
          Numéro Mobile Money
        </label>
        <div className={`${styles.phoneRow} ${error && !phoneValid(phone) ? styles.phoneRowInvalid : ''}`}>
          <span className={styles.phonePrefix}>+237</span>
          <input
            id="wd-phone"
            className={styles.phoneInput}
            type="tel"
            inputMode="tel"
            placeholder="6 77 12 34 56"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
      </div>

      {error && (
        <span className={styles.errorLine} role="alert">
          {error}
        </span>
      )}

      <div className={styles.footer}>
        <div className={styles.summary}>
          <span className={styles.summaryLabel}>Vous retirez</span>
          <span className={styles.summaryValue}>{formatMoney(numAmount, loc)}</span>
        </div>
        <Button
          type="submit"
          variant="gold"
          size="lg"
          block
          loading={submitting}
          disabled={numAmount < minWithdraw || numAmount > balance}
        >
          {submitting ? 'Envoi…' : 'Demander le retrait'}
        </Button>
      </div>
    </form>
  );
}
