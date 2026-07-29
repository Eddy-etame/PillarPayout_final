'use client';
// ============================================================================
// /profile/verification — LA VÉRIFICATION D'IDENTITÉ
// ----------------------------------------------------------------------------
// Le seul moment de friction du produit. Il est donc écrit comme une promesse,
// pas comme un formulaire administratif : on dit POURQUOI (la loi, et le fait
// que l'opérateur Mobile Money refuse un versement à un inconnu), COMBIEN DE
// TEMPS (deux minutes), et CE QU'ON NE DEMANDE PAS (aucune photo, aucun scan,
// aucun document envoyé nulle part).
//
// Quatre états, jamais mélangés :
//   unverified → le formulaire, avec la raison affichée au-dessus.
//   pending    → « on regarde votre dossier ». Aucun bouton : le joueur a fait
//                sa part, lui remontrer le formulaire serait un mensonge.
//   verified   → confirmation sobre + retour au retrait.
//   rejected   → le motif écrit par l'opérateur, puis le formulaire prérempli
//                d'intention : on corrige, on renvoie.
//
// RIEN N'EST CALCULÉ ICI et rien n'est stocké côté navigateur : tout passe par
// /api/kyc, qui prend l'identité DU JETON et jamais du corps de la requête. La
// réponse GET ne renvoie même pas au joueur son propre nom ni sa date de
// naissance — un JSON, ça finit dans un log.
// ============================================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { Button, Badge, Input, Select, Spinner, useToast } from '@/components/ui';
import { Reveal } from '@/components/motion/Reveal';
import { ID_TYPES, KYC_LABELS, KYC_MIN_AGE } from '@/lib/kyc';
import styles from './verification.module.css';

const ID_TYPE_LABEL = Object.fromEntries(ID_TYPES.map((t) => [t.value, t.label]));

function dateTimeFR(d) {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleDateString('fr-CM', {
      day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

// La date maximale acceptable dans le champ : aujourd'hui moins 18 ans. Le
// navigateur bloque déjà le choix ; le serveur revérifie de toute façon.
function maxDob() {
  const d = new Date();
  d.setFullYear(d.getFullYear() - KYC_MIN_AGE);
  return d.toISOString().slice(0, 10);
}

export default function VerificationPage() {
  const { session, profile, loading: authLoading } = useAuth();
  const toast = useToast();
  const token = session?.access_token || null;

  const [state, setState] = useState('loading'); // loading | ok | unauth | error
  const [data, setData] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [field, setField] = useState(null);

  const [fullName, setFullName] = useState('');
  const [dob, setDob] = useState('');
  const [idType, setIdType] = useState('cni');
  const [idNumber, setIdNumber] = useState('');
  const [city, setCity] = useState('');
  const [phone, setPhone] = useState('');

  const load = useCallback(async () => {
    if (!token) {
      setState('unauth');
      return;
    }
    try {
      const res = await fetch('/api/kyc', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      if (res.status === 401) {
        setState('unauth');
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.ok === false) throw new Error(json.error || 'Échec');
      setData(json);
      setState('ok');
    } catch {
      setState((p) => (p === 'ok' ? 'ok' : 'error'));
    }
  }, [token]);

  useEffect(() => {
    if (authLoading) return;
    load();
  }, [authLoading, load]);

  const status = data?.status || 'unverified';
  const meta = KYC_LABELS[status] || KYC_LABELS.unverified;

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setField(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/kyc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          fullName, dateOfBirth: dob, idType, idNumber, city, phone,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.ok === false) {
        setError(json.error || "L'envoi a échoué. Réessayez.");
        setField(json.field || null);
        toast.error(json.error || "L'envoi a échoué.");
        return;
      }
      toast.success('Vérification envoyée.');
      // On vide les champs immédiatement : ces données n'ont plus rien à faire
      // en mémoire du navigateur une fois le dossier parti.
      setFullName(''); setDob(''); setIdNumber(''); setCity(''); setPhone('');
      await load();
    } catch {
      setError('Erreur réseau. Réessayez.');
      toast.error('Erreur réseau.');
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit = useMemo(
    () => fullName.trim().length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(dob) && idNumber.trim().length >= 5,
    [fullName, dob, idNumber]
  );

  /* ------------------------------------------------------------------ gates */
  if (authLoading || state === 'loading') {
    return (
      <main className={`pp-container ${styles.page}`}>
        <div className={styles.center}><Spinner size="lg" /></div>
      </main>
    );
  }

  if (state === 'unauth') {
    return (
      <main className={`pp-container ${styles.page}`}>
        <div className={styles.shell}>
          <header className={styles.masthead}>
            <Link href="/profile" className={styles.back}>← Profil</Link>
            <h1 className={styles.h1}>Vérifiez votre <em>identité.</em></h1>
            <p className={styles.lede}>
              Connectez-vous pour vérifier votre identité et débloquer les retraits.
            </p>
          </header>
          <Link href="/auth" className="pp-btn pp-btn--gold pp-btn--lg" style={{ alignSelf: 'flex-start' }}>
            Se connecter
          </Link>
        </div>
      </main>
    );
  }

  if (state === 'error') {
    return (
      <main className={`pp-container ${styles.page}`}>
        <div className={styles.shell}>
          <header className={styles.masthead}>
            <Link href="/profile" className={styles.back}>← Profil</Link>
            <h1 className={styles.h1}>Vérification <em>indisponible.</em></h1>
            <p className={styles.lede}>Nous n’avons pas pu charger votre dossier. Réessayez dans un instant.</p>
          </header>
          <Button variant="gold" onClick={load} style={{ alignSelf: 'flex-start' }}>Réessayer</Button>
        </div>
      </main>
    );
  }

  const submission = data?.submission || null;
  const showForm = status === 'unverified' || status === 'rejected';

  return (
    <main className={`pp-container ${styles.page}`}>
      <div className={styles.shell}>
        {/* 00 · Masthead */}
        <header className={styles.masthead}>
          <Link href="/profile" className={styles.back}>← Profil</Link>
          <Reveal as="span" className="pp-eyebrow">Conformité · Une seule fois</Reveal>
          <Reveal as="h1" variant="up" delay={60} className={styles.h1}>
            Vérifiez votre <em>identité.</em>
          </Reveal>
          <Reveal as="div" delay={120} className={styles.badgeRow}>
            <Badge tone={meta.tone} dot={status !== 'unverified'}>{meta.label}</Badge>
            {data?.enforced === false && (
              <span className={styles.softNote}>
                Les retraits ne l’exigent pas encore — vous pouvez vous vérifier dès maintenant.
              </span>
            )}
          </Reveal>
          <Reveal as="p" delay={160} className={styles.lede}>
            La vérification est demandée <b>avant votre premier retrait</b>, jamais pour jouer. Elle prend
            deux minutes et ne se fait qu’une fois. C’est la loi camerounaise sur les jeux d’argent, et c’est
            aussi ce que l’opérateur Mobile Money exige avant d’envoyer de l’argent à quelqu’un.
          </Reveal>
        </header>

        {/* 01 · État courant */}
        {status === 'pending' && (
          <section className={styles.sec}>
            <div className={`${styles.statusCard} ${styles.statusPending}`}>
              <span className={styles.statusKicker}>Dossier en cours d’examen</span>
              <h2 className={styles.statusTitle}>Nous regardons votre dossier.</h2>
              <p className={styles.statusText}>
                Reçu le {dateTimeFR(submission?.createdAt)}. Vous n’avez rien de plus à faire : dès qu’il est
                validé, vos retraits sont débloqués. Si quelque chose manque, nous vous dirons quoi corriger.
              </p>
              {submission?.idType && (
                <p className={styles.statusMeta}>
                  {ID_TYPE_LABEL[submission.idType] || submission.idType} · {submission.idNumberMasked}
                </p>
              )}
            </div>
          </section>
        )}

        {status === 'verified' && (
          <section className={styles.sec}>
            <div className={`${styles.statusCard} ${styles.statusOk}`}>
              <span className={styles.statusKicker}>Identité vérifiée</span>
              <h2 className={styles.statusTitle}>C’est fait. Vos retraits sont ouverts.</h2>
              <p className={styles.statusText}>
                {submission?.reviewedAt
                  ? `Validée le ${dateTimeFR(submission.reviewedAt)}.`
                  : 'Votre compte est vérifié.'}{' '}
                Vous n’aurez plus jamais à refaire cette étape.
              </p>
              <div className={styles.statusActions}>
                <Link href="/wallet" className="pp-btn pp-btn--gold">Retirer mon argent</Link>
                <Link href="/profile" className="pp-btn pp-btn--ghost">Retour au profil</Link>
              </div>
            </div>
          </section>
        )}

        {status === 'rejected' && (
          <section className={styles.sec}>
            <div className={`${styles.statusCard} ${styles.statusRejected}`}>
              <span className={styles.statusKicker}>Dossier refusé</span>
              <h2 className={styles.statusTitle}>Il faut corriger une chose.</h2>
              <p className={styles.statusText}>
                {submission?.rejectReason
                  ? `Motif : « ${submission.rejectReason} »`
                  : 'Les informations envoyées n’ont pas pu être confirmées.'}
              </p>
              <p className={styles.statusText}>
                Corrigez ci-dessous et renvoyez — il n’y a aucune limite au nombre d’essais.
              </p>
            </div>
          </section>
        )}

        {/* 02 · Le formulaire */}
        {showForm && (
          <section className={styles.sec}>
            <div className={styles.secHead}>
              <span className={styles.secIndex}>01</span>
              <h2 className={styles.secTitle}>Vos informations.</h2>
            </div>

            {data?.ready === false ? (
              <div className={styles.notReady}>
                La vérification d’identité n’est pas encore ouverte sur ce déploiement. Revenez bientôt —
                aucun retrait ne vous sera refusé sans que cette page fonctionne.
              </div>
            ) : (
              <form className={styles.form} onSubmit={submit} noValidate>
                <Input
                  label="Nom complet"
                  placeholder="Tel qu’il figure sur votre pièce"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  autoComplete="name"
                  invalid={field === 'fullName'}
                  hint="Exactement comme sur la pièce — un prénom manquant fait refuser le dossier."
                />

                <Input
                  label="Date de naissance"
                  type="date"
                  value={dob}
                  max={maxDob()}
                  onChange={(e) => setDob(e.target.value)}
                  invalid={field === 'dateOfBirth'}
                  hint={`${KYC_MIN_AGE} ans révolus minimum.`}
                />

                <Select
                  label="Type de pièce"
                  value={idType}
                  onChange={(e) => setIdType(e.target.value)}
                  options={ID_TYPES}
                  hint="Une pièce officielle en cours de validité."
                />

                <Input
                  label="Numéro de la pièce"
                  placeholder="Ex. 123456789"
                  value={idNumber}
                  onChange={(e) => setIdNumber(e.target.value.toUpperCase())}
                  invalid={field === 'idNumber'}
                  className="pp-mono"
                  hint="Chiffres et lettres uniquement. Il n’est jamais réaffiché en entier."
                />

                <Input
                  label="Ville (facultatif)"
                  placeholder="Douala, Yaoundé…"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  invalid={field === 'city'}
                />

                <Input
                  label="Téléphone (facultatif)"
                  placeholder="6 77 12 34 56"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  invalid={field === 'phone'}
                  hint="Le numéro sur lequel vous recevrez vos retraits."
                />

                {error && (
                  <span className={styles.errorLine} role="alert">{error}</span>
                )}

                <div className={styles.formFooter}>
                  <Button type="submit" variant="gold" size="lg" loading={submitting} disabled={!canSubmit}>
                    {submitting ? 'Envoi…' : 'Envoyer ma vérification'}
                  </Button>
                </div>
              </form>
            )}
          </section>
        )}

        {/* 03 · Ce qu'on fait de vos données — la contrepartie de la friction */}
        <section className={styles.sec}>
          <div className={styles.secHead}>
            <span className={styles.secIndex}>{showForm ? '02' : '01'}</span>
            <h2 className={styles.secTitle}>Ce qu’on garde. Ce qu’on ne garde pas.</h2>
          </div>
          <ul className={styles.promises}>
            <li>
              <b>Aucune photo, aucun scan.</b>
              <span>
                Nous ne vous demandons pas de photographier votre carte. Rien à téléverser, rien à envoyer par
                WhatsApp. Nous stockons des lignes de texte, pas des images d’une pièce d’identité.
              </span>
            </li>
            <li>
              <b>Le strict nécessaire.</b>
              <span>
                Nom, date de naissance, type et numéro de pièce, ville et téléphone. Rien d’autre — pas de
                profession, pas d’adresse complète, pas de contacts.
              </span>
            </li>
            <li>
              <b>Le numéro est masqué partout.</b>
              <span>
                Même notre propre console n’affiche que les quatre derniers caractères. Il n’apparaît dans
                aucun journal, aucune notification, aucune page.
              </span>
            </li>
            <li>
              <b>Ça sert à une seule chose.</b>
              <span>
                Vous payer. Ces informations ne servent ni à la publicité, ni au partage, ni à la revente, et
                ne sont transmises qu’à ce que la loi impose.
              </span>
            </li>
          </ul>
          <p className={styles.legalNote}>
            Voir aussi nos <Link href="/legal">conditions et notre politique de confidentialité</Link>.
          </p>
        </section>
      </div>
    </main>
  );
}
