'use client';
// ============================================================================
// /recu/<ref>?h=<clé> — LE REÇU, ET SA VÉRIFICATION.
//
// Cette page est PUBLIQUE et sans état de session : elle rend exactement le même
// document pour le joueur qui vient de retirer et pour l'inconnu à qui il envoie
// la capture. C'est délibéré — une preuve qui ne s'affiche que connecté n'est
// pas une preuve, c'est un écran privé.
//
// Elle n'affiche RIEN qu'elle n'ait fait valider par /api/receipt/verify :
// aucune donnée ne vient de l'URL sauf la référence et la clé, et le serveur
// seul décide si le couple est authentique. Une page qui afficherait une durée
// tirée de ?d=6min serait un générateur de faux reçus.
//
// TROIS ÉTATS, TOUS HONNÊTES :
//   • clé absente     → on ne bluffe pas, on envoie vers le vérificateur ;
//   • couple invalide → on le dit franchement (« nous ne reconnaissons pas ce
//                       reçu »), sans laisser croire à une panne ;
//   • valide          → le document, puis les actions HORS du cadre.
//
// Le bouton « Partager » n'apparaît que si le VISITEUR EST LE PROPRIÉTAIRE du
// reçu — vérifié par une lecture RLS de withdrawal_receipts (« read own »), pas
// par une supposition. Un joueur ne doit pas pouvoir envoyer « j'ai été payé »
// avec le reçu de quelqu'un d'autre. Pour tout le monde d'autre, la même page
// devient ce qu'elle doit être : la meilleure page d'atterrissage du produit.
// ============================================================================
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import { getSupabase } from '@/lib/supabase/client';
import { Button, Spinner, useToast } from '@/components/ui';
import { durationPhrase } from '@/lib/format';
import { buildReceiptShare, shareOrCopy, canNativeShare } from '@/lib/share';
import { track } from '@/lib/analytics';
import ReceiptDoc from '../ReceiptDoc';
import styles from '../receipt.module.css';

// useSearchParams impose une frontière Suspense (Next 14) — sans elle, le build
// échoue sur cette route. Le fallback est le même écran de vérification que le
// premier rendu client : aucun saut visuel.
export default function ReceiptPage() {
  return (
    <Suspense
      fallback={
        <main className={styles.page}>
          <div className={styles.state}>
            <Spinner size="lg" />
            <p className={styles.stateText}>Vérification du reçu…</p>
          </div>
        </main>
      }
    >
      <ReceiptView />
    </Suspense>
  );
}

function ReceiptView() {
  const params = useParams();
  const search = useSearchParams();
  const toast = useToast();
  const { user, profile } = useAuth();

  const reference = String(params?.ref || '').toUpperCase();
  const key = String(search?.get('h') || '');

  const [state, setState] = useState('loading'); // loading | valid | invalid | nokey | down
  const [data, setData] = useState(null);
  const [owned, setOwned] = useState(false);
  const [host, setHost] = useState('pillarpayout.com');

  useEffect(() => {
    if (typeof window !== 'undefined') setHost(window.location.host);
  }, []);

  useEffect(() => {
    if (!key) {
      setState('nokey');
      return undefined;
    }
    let alive = true;
    setState('loading');
    fetch(`/api/receipt/verify?ref=${encodeURIComponent(reference)}&h=${encodeURIComponent(key)}`)
      .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        if (!alive) return;
        if (!ok && j?.reason === 'unavailable') {
          setState('down');
          return;
        }
        if (j?.valid) {
          setData(j);
          setState('valid');
          // Combien de reçus sont réellement OUVERTS par des tiers : c'est la
          // seule mesure honnête de la boucle « preuve → nouveau joueur ».
          track('receipt_view', { valid: true });
        } else {
          setState('invalid');
          track('receipt_view', { valid: false, reason: j?.reason || 'unknown' });
        }
      })
      .catch(() => {
        if (alive) setState('down');
      });
    return () => {
      alive = false;
    };
  }, [reference, key]);

  // Propriétaire ? RLS répond seule : la policy « wreceipt: read own » ne rend
  // la ligne qu'au joueur dont c'est le retrait. Aucune ligne = pas le sien.
  useEffect(() => {
    const sb = getSupabase();
    if (!user || !sb || state !== 'valid') {
      setOwned(false);
      return undefined;
    }
    let alive = true;
    sb.from('withdrawal_receipts')
      .select('ref')
      .eq('ref', data?.ref || reference)
      .maybeSingle()
      .then(({ data: row }) => {
        if (alive) setOwned(Boolean(row?.ref));
      });
    return () => {
      alive = false;
    };
  }, [user, state, data?.ref, reference]);

  const sharePayload = useMemo(() => {
    if (!data?.valid) return null;
    return buildReceiptShare({
      ref: data.ref,
      duration: durationPhrase(data.durationMs),
      code: profile?.referral_code || '',
    });
  }, [data, profile?.referral_code]);

  const onShare = useCallback(async () => {
    if (!sharePayload) return;
    track('share_receipt_click', {
      has_code: Boolean(profile?.referral_code),
      native: canNativeShare(),
    });
    const result = await shareOrCopy(sharePayload, { where: 'receipt' });
    if (result === 'copied') toast.success('Message et lien copiés — collez-les sur WhatsApp.');
    else if (result === 'failed') toast.error('Partage impossible sur cet appareil.');
  }, [sharePayload, profile?.referral_code, toast]);

  // ---------------------------------------------------------------- états
  if (state === 'loading') {
    return (
      <main className={styles.page}>
        <div className={styles.state}>
          <Spinner size="lg" />
          <p className={styles.stateText}>Vérification du reçu…</p>
        </div>
      </main>
    );
  }

  if (state === 'nokey' || state === 'invalid' || state === 'down') {
    const copy = {
      nokey: {
        title: 'Clé de vérification manquante',
        text: 'Un reçu se vérifie avec sa référence ET sa clé. Les deux sont imprimées sur le document — recopiez-les ci-dessous.',
      },
      invalid: {
        title: 'Ce reçu n’est pas reconnu',
        // The glyphs were the joke: this line used to read "un 0 pris pour un O",
        // and in the mono face those two characters are indistinguishable — so
        // the sentence performed the confusion instead of explaining it. Name
        // the characters in words and the warning survives any typeface.
        text: 'Aucun retrait PillarPayout ne correspond à cette référence et à cette clé. Vérifiez la saisie — un zéro confondu avec la lettre O suffit — ou méfiez-vous du document qu’on vous a envoyé.',
      },
      down: {
        title: 'Vérification indisponible',
        text: 'Nous ne pouvons pas vérifier ce reçu pour l’instant. Réessayez dans un moment — nous préférons ne rien affirmer plutôt que d’affirmer à tort.',
      },
    }[state];

    return (
      <main className={styles.page}>
        <div className={styles.state}>
          <h1 className={styles.stateTitle}>{copy.title}</h1>
          <p className={styles.stateText}>{copy.text}</p>
          <Link href={`/recu?ref=${encodeURIComponent(reference)}`} className="pp-btn pp-btn--gold">
            Vérifier un reçu
          </Link>
        </div>
      </main>
    );
  }

  // ---------------------------------------------------------------- valide
  return (
    <main className={styles.page}>
      <ReceiptDoc
        reference={data.ref}
        requestedAt={data.requestedAt}
        completedAt={data.completedAt}
        durationMs={data.durationMs}
        verifyKey={key}
        host={host}
      />

      <div className={styles.actions}>
        {owned ? (
          <>
            <Button variant="gold" size="lg" block onClick={onShare}>
              Partager ma preuve de paiement
            </Button>
            <p className={styles.actionsNote}>
              Le message part avec votre lien de parrainage. Aucun montant n’est
              partagé — ni ici, ni sur le reçu.
            </p>
            <Link href="/wallet" className={styles.backLink}>
              ← Mes retraits
            </Link>
          </>
        ) : (
          <>
            {/* Pour un inconnu, c'est LA phrase de la page : la seule qui
                réponde à la question que ce marché se pose vraiment. */}
            <p className={styles.verdict}>
              <span className={styles.verdictMark} aria-hidden="true">
                ✓
              </span>
              <span>
                Reçu authentique. PillarPayout a payé ce retrait en{' '}
                <b>{durationPhrase(data.durationMs)}</b>.
              </span>
            </p>
            <Link href="/play" className="pp-btn pp-btn--gold pp-btn--lg pp-btn--block">
              Jouer sur PillarPayout
            </Link>
            <div className={styles.actionsLinks}>
              <Link href="/fairness">Équité prouvable</Link>
              <span aria-hidden="true">·</span>
              <Link href="/recu">Vérifier un autre reçu</Link>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
