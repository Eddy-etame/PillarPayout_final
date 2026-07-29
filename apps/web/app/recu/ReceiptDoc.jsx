// ============================================================================
// ReceiptDoc — le cadre qui voyage.
//
// Tout ce qui est ici finira en capture d'écran dans un groupe WhatsApp, donc
// tout ce qui est ici doit tenir debout SANS le reste du site : la marque, le
// domaine, la durée, les deux horodatages, la référence, la clé, et l'adresse
// où n'importe qui peut vérifier. Rien d'autre. Aucun bouton (les actions
// vivent hors du cadre), aucune couleur qui ne soit pas dans les tokens.
//
// LES DEUX HORODATAGES SONT LÀ EXPRÈS. « Traité en 6 min » est une affirmation ;
// « demandé 14:01, payé 14:07 » est une soustraction que le lecteur fait
// lui-même. Sur ce marché, on ne demande pas qu'on nous croie sur parole.
//
// AUCUN MONTANT. Jamais. Et l'absence est ÉCRITE sur le document : sans ça elle
// se lit comme un oubli, alors que c'est la protection du joueur (personne
// n'apprend ce qu'il a sur lui) et celle de l'opérateur (nous sommes
// pré-licence : une somme datée et publique est une pièce à conviction).
// ============================================================================
import { formatDuration } from '@/lib/format';
import styles from './receipt.module.css';

const DT = { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' };

function dateTimeFR(iso) {
  try {
    return new Date(iso).toLocaleString('fr-CM', DT).replace(',', ' ·');
  } catch {
    return '';
  }
}

// `reference`, jamais `ref` : React intercepte une prop nommée `ref` sur un
// composant fonction — elle n'arriverait jamais jusqu'ici.
export default function ReceiptDoc({ reference, requestedAt, completedAt, durationMs, verifyKey, host }) {
  return (
    <article className={styles.doc} aria-label={`Reçu de retrait ${reference}`}>
      <header className={styles.head}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={styles.headMark} src="/brand/icon-transparent-w96.png" alt="" width={26} height={26} />
        <span className={styles.headText}>
          <b className={styles.wordmark}>PILLARPAYOUT</b>
          <span className={styles.docKind}>Reçu de retrait</span>
        </span>
      </header>

      <div className={styles.stamp} aria-hidden="true">
        <span className={styles.stampWord}>VÉRIFIÉ</span>
        <span className={styles.stampSub}>Signature valide</span>
      </div>

      <div className={styles.hero}>
        <span className={styles.heroLabel}>Retrait traité en</span>
        <strong className={styles.heroValue}>{formatDuration(durationMs)}</strong>
        <span className={styles.heroNote}>
          Délai réel entre la demande du joueur et le paiement effectué.
        </span>
      </div>

      <div className={styles.tear} aria-hidden="true" />

      <dl className={styles.rows}>
        <div className={styles.row}>
          <dt className={styles.rowKey}>Demandé</dt>
          <dd className={styles.rowVal}>{dateTimeFR(requestedAt)}</dd>
        </div>
        <div className={styles.row}>
          <dt className={styles.rowKey}>Payé</dt>
          <dd className={styles.rowVal}>{dateTimeFR(completedAt)}</dd>
        </div>
        <div className={styles.row}>
          <dt className={styles.rowKey}>Référence</dt>
          <dd className={`${styles.rowVal} ${styles.rowValStrong}`}>{reference}</dd>
        </div>
        <div className={styles.row}>
          <dt className={styles.rowKey}>Clé</dt>
          <dd className={styles.rowVal}>{verifyKey}</dd>
        </div>
      </dl>

      <p className={styles.noAmount}>
        <span className={styles.noAmountMark} aria-hidden="true">
          ✕
        </span>
        <span>
          Aucun montant ne figure sur ce reçu, volontairement. Il prouve que
          PillarPayout paie — pas ce que ce joueur possède.
        </span>
      </p>

      <footer className={styles.foot}>
        <span className={styles.footCheck}>Vérifiable par n’importe qui sur</span>
        <span className={styles.footDomain}>{host || 'pillarpayout.com'}/recu</span>
      </footer>
    </article>
  );
}
