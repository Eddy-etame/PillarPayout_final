// /recu/<ref> — SEO shell (server component).
//
// NOINDEX, délibérément. Un reçu individuel est une pièce que le joueur
// distribue lui-même, à qui il veut ; ce n'est pas une page de catalogue. Le
// laisser indexer produirait, à l'échelle, un répertoire public et daté de nos
// paiements — exactement le genre d'archive qu'un opérateur pré-licence ne doit
// pas offrir à un moteur de recherche, même sans montants.
//
// La page indexable est le VÉRIFICATEUR (/recu), qui n'expose aucun reçu.
import { SITE_NAME } from '@/lib/seo';

export const metadata = {
  title: 'Reçu de retrait',
  description:
    `Reçu de retrait ${SITE_NAME} : référence, date et délai de traitement, vérifiables par tous. Aucun montant n'y figure.`,
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
};

export default function ReceiptDocLayout({ children }) {
  return children;
}
