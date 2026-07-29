// Plain-text mirror of the FAQ rendered in SupportClient.jsx.
//
// Why a mirror: the on-screen answers are JSX (they carry <strong>, <code> and
// live FCFA formatting), and schema.org FAQPage answers must be plain text.
// Keep this list in lockstep with CATEGORIES in SupportClient.jsx — same
// questions, same order, same substance. Google requires the marked-up Q&A to
// match what the user actually sees on the page.
//
// `cat` mirrors the CATEGORIES `value` in SupportClient.jsx ('play' | 'fair' |
// 'wallet' | 'account'). It exists so other screens can REUSE a slice of this
// copy instead of writing a second version of it — /play's "Comment jouer"
// modal renders FAQ_TEXT.filter(f => f.cat === 'play'). One source of truth.

export const FAQ_TEXT = [
  // --- Comment jouer -------------------------------------------------------
  {
    cat: 'play',
    q: 'Comment fonctionne PillarPayout ?',
    a: 'Le pilier s’élève et le multiplicateur grimpe en temps réel. Encaissez avant l’effondrement pour remporter votre mise multipliée. Si le pilier s’effondre avant votre encaissement, la mise du tour est perdue.',
  },
  {
    cat: 'play',
    q: 'Comment placer une mise ?',
    a: 'Pendant la fenêtre de mise, choisissez un montant entre 100 FCFA et 100 000 FCFA, puis validez. Une seule mise active par tour.',
  },
  {
    cat: 'play',
    q: 'Qu’est-ce que l’encaissement automatique ?',
    a: 'Définissez un multiplicateur cible (par exemple 2,00×) avant le départ : le système encaisse automatiquement dès que ce seuil est atteint, même si vous quittez l’écran.',
  },
  {
    cat: 'play',
    q: 'Quelle est la mise minimale et maximale ?',
    a: 'De 100 FCFA à 100 000 FCFA par tour. Jouez toujours dans la limite de votre budget.',
  },

  // --- Équité prouvable ----------------------------------------------------
  {
    cat: 'fair',
    q: 'Que veut dire « équité prouvable » ?',
    a: 'Chaque tour repose sur une graine serveur (server seed) dont le hash est publié avant l’ouverture des mises. Le résultat est donc scellé avant que quiconque ne mise : ni le joueur ni la plateforme ne peuvent le modifier.',
  },
  {
    cat: 'fair',
    q: 'Comment vérifier un tour ?',
    a: 'Après le tour, la graine est révélée. Recalculez son SHA-256 et comparez-le au hash affiché avant le tour : s’ils correspondent, le résultat n’a pas été altéré. La page Équité prouvable détaille chaque étape et permet de recalculer le point de crash dans votre navigateur.',
  },
  {
    cat: 'fair',
    q: 'Quel est l’avantage de la maison ?',
    a: 'Il est transparent et déterministe, appliqué de la même façon à chaque tour. Aucun tour n’est truqué individuellement : le hash verrouille le résultat à l’avance.',
  },
  {
    cat: 'fair',
    q: 'Le résultat peut-il changer après ma mise ?',
    a: 'Non. Le hash est engagé avant les mises. Modifier le résultat casserait la vérification : la fraude serait détectable par n’importe quel joueur.',
  },

  // --- Dépôts & Retraits ---------------------------------------------------
  {
    cat: 'wallet',
    q: 'Comment déposer des fonds ?',
    a: 'Par Mobile Money : MTN Mobile Money et Orange Money. Choisissez le montant, confirmez sur votre téléphone, et votre solde est crédité.',
  },
  {
    cat: 'wallet',
    q: 'Combien de temps prend un dépôt ?',
    a: 'Les dépôts Mobile Money sont généralement quasi instantanés après confirmation de l’opérateur.',
  },
  {
    cat: 'wallet',
    q: 'Comment retirer mes gains ?',
    a: 'Depuis votre portefeuille, demandez un retrait vers votre compte Mobile Money. Le solde disponible est versé sur le numéro associé à votre compte.',
  },
  {
    cat: 'wallet',
    q: 'Quelle est la devise utilisée ?',
    a: 'Tous les montants sont en FCFA (XAF). D’éventuels frais de l’opérateur Mobile Money peuvent s’appliquer selon votre fournisseur.',
  },

  // --- Compte & Contact ----------------------------------------------------
  {
    cat: 'account',
    q: 'Quel est l’âge minimum pour jouer ?',
    a: 'PillarPayout est strictement réservé aux personnes de 18 ans et plus. Jouez de manière responsable.',
  },
  {
    cat: 'account',
    q: 'Je veux fixer des limites de jeu.',
    a: 'Le jeu doit rester un divertissement. Fixez-vous un budget avant de jouer et ne le dépassez jamais. Consultez la page Jeu responsable pour nos conseils et ressources d’aide.',
  },
  {
    cat: 'account',
    q: 'Comment contacter le support ?',
    a: 'Utilisez le formulaire de contact de cette page : décrivez votre problème avec le plus de détails possible (numéro de tour, montant, capture d’écran). Nous répondons généralement sous 24 heures.',
  },
];

export default FAQ_TEXT;
