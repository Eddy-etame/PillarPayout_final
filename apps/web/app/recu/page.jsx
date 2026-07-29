'use client';
// ============================================================================
// /recu — LE VÉRIFICATEUR DE REÇUS (public, sans compte).
//
// Le destinataire d'une preuve de paiement reçoit une CAPTURE D'ÉCRAN. Une
// capture n'a aucun lien cliquable : la seule vérification qui existe vraiment
// est celle qu'il peut faire en retapant deux chaînes de caractères. C'est cette
// page. Sans elle, le reçu n'est qu'une image, et une image se fabrique.
//
// Deux champs, gros, en mono, en majuscules automatiques, tolérants sur la
// forme (préfixe PP- optionnel, espaces et tirets ignorés — voir
// normalizeRef côté serveur). L'alphabet des références exclut déjà I, L, O et
// U pour qu'un 0 ne se confonde avec un O sur un écran fissuré.
//
// La vérification elle-même n'a pas lieu ici : on redirige vers /recu/<ref>?h=…
// qui interroge /api/receipt/verify. Une seule route de vérité, une seule page
// de résultat, qu'on arrive par un lien ou par la saisie manuelle.
// ============================================================================
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui';
import styles from './receipt.module.css';

export default function VerifyPage() {
  return (
    <Suspense fallback={<main className={styles.page} />}>
      <VerifyForm />
    </Suspense>
  );
}

function VerifyForm() {
  const router = useRouter();
  const search = useSearchParams();
  const [ref, setRef] = useState('');
  const [key, setKey] = useState('');
  const [error, setError] = useState(null);

  // Arrivée depuis un reçu sans clé : la référence est déjà connue, on ne la
  // fait pas retaper.
  useEffect(() => {
    const pre = search?.get('ref');
    if (pre) setRef(String(pre).toUpperCase());
  }, [search]);

  const submit = (e) => {
    e.preventDefault();
    const cleanRef = ref.toUpperCase().replace(/[^0-9A-Z]/g, '');
    const body = cleanRef.startsWith('PP') ? cleanRef.slice(2) : cleanRef;
    const cleanKey = key.toLowerCase().replace(/[^0-9a-f]/g, '');
    if (body.length !== 8) {
      setError('La référence compte 8 caractères après « PP- ».');
      return;
    }
    if (cleanKey.length !== 12) {
      setError('La clé compte 12 caractères (chiffres et lettres de a à f).');
      return;
    }
    setError(null);
    router.push(`/recu/PP-${body}?h=${cleanKey}`);
  };

  return (
    <main className={styles.page}>
      <div className={styles.verifier}>
        <header className={styles.verifierHead}>
          <span className={styles.eyebrow}>Vérification</span>
          <h1 className={styles.title}>Ce reçu est-il vrai ?</h1>
          <p className={styles.lede}>
            Quelqu’un vous a envoyé un reçu de retrait PillarPayout. Recopiez la
            référence et la clé imprimées dessus : nous vous dirons s’il est
            authentique et en combien de temps ce retrait a été payé.
          </p>
        </header>

        <form className={styles.form} onSubmit={submit} noValidate>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="rc-ref">
              Référence
            </label>
            <input
              id="rc-ref"
              className={styles.input}
              value={ref}
              onChange={(e) => setRef(e.target.value.toUpperCase())}
              placeholder="PP-4KD9F2X7"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              inputMode="text"
            />
          </div>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="rc-key">
              Clé
            </label>
            <input
              id="rc-key"
              className={styles.input}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="9c1f4a2b77e3"
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
            />
          </div>
          {error && (
            <span className={styles.formError} role="alert">
              {error}
            </span>
          )}
          <Button type="submit" variant="gold" size="lg" block>
            Vérifier ce reçu
          </Button>
        </form>

        <p className={styles.explain}>
          <b>Ce que la vérification affiche :</b> si le reçu est authentique, la
          date de la demande, la date du paiement et le délai. <b>Ce qu’elle
          n’affichera jamais :</b> un montant, un solde ou l’identité du joueur.
          Un reçu prouve que nous payons — pas ce que quelqu’un possède.{' '}
          <Link href="/fairness" className="pp-gold-text">
            L’équité de chaque tour se vérifie de la même façon →
          </Link>
        </p>
      </div>
    </main>
  );
}
