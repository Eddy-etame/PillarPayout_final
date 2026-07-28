'use client';
// Recharge — AURUM deposit + withdrawal screen (port of legacy RechargePage.tsx).
// Mobile-money first (MTN MoMo / Orange Money), FCFA, French-first. Reuses the
// AURUM component library + tokens; screen-specific styling lives in the module.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { getSupabase } from '@/lib/supabase/client';
import { useLocale } from '@/hooks/useLocale';
import { formatMoney, formatAmount, depositMin, depositPresets } from '@/lib/locale';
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

          {/* ── Transaction module ── */}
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
              <WithdrawForm balance={balance} authedPost={authedPost} toast={toast} loc={loc} />
            )}
          </Reveal>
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

/* --------------------------------------------------------------- Withdrawal */
function WithdrawForm({ balance, authedPost, toast, loc }) {
  const [provider, setProvider] = useState('mtn');
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(null); // {reference, amount}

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
      setDone({ reference: res?.reference ?? res?.transactionId, amount: numAmount });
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
    return (
      <Panel>
        <div className={styles.state}>
          <div className={`${styles.statePulse} ${styles.pendingRing}`} aria-hidden="true" />
          <Badge tone="gold" dot>
            En traitement
          </Badge>
          <h2 className={styles.stateTitle}>Demande envoyée</h2>
          <p className={styles.stateText}>
            Votre retrait de <b className="pp-mono">{formatMoney(done.amount, loc)}</b> vers {providerMeta.name} (
            <b className="pp-mono">{cleanPhone(phone)}</b>) est en cours de traitement. Vous serez crédité après
            validation.
          </p>
          {done.reference && <p className={styles.ref}>Réf. {done.reference}</p>}
          <div className={styles.stateActions}>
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
