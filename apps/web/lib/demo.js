// ============================================================================
// demo.js — Guest play-money (DÉMO) constants + localized conversion-funnel copy.
//
// Guests play instantly with VIRTUAL credits against the real live rounds
// (real timing, real crash points, real provably-fair sequence) — but the money
// is client-side only and never touches the server balance. Everything guest is
// badged DÉMO and must never imply real odds or real winnings.
//
// Funnel copy is LOCALIZED to the player's locale LANGUAGE (lib/locale). We ship
// fr (home market), en and pt; anything else falls back to fr. Money amounts are
// injected pre-formatted (formatMoney) so grouping/symbol stay locale-correct.
// ============================================================================
import { getLocale } from './locale';

export const DEMO_KEYS = {
  balance: 'pp_demo_balance',
  won: 'pp_demo_won',
  rounds: 'pp_demo_rounds',
  seen: 'pp_demo_cta_seen', // JSON: which once-only CTAs have fired (persists across reloads)
};

// Starting virtual credits: 50× the market floor, so the pot feels generous but
// stays scaled to local purchasing power (5 000 FCFA, 10 €, 5 000 ₦, 100 GH₵…).
export function demoStart(loc = getLocale()) {
  return (loc?.minBet || 100) * 50;
}

// Language from the locale tag ('fr-CM' -> 'fr'). Shipped: fr | en | pt.
export function langOf(loc = getLocale()) {
  const l = String(loc?.locale || 'fr').split('-')[0].toLowerCase();
  return ['fr', 'en', 'pt'].includes(l) ? l : 'fr';
}

// Default dial code for the one-tap signup, keyed off the resolved country.
const DIAL_BY_COUNTRY = {
  CM: '+237', CI: '+225', SN: '+221', BF: '+226', ML: '+223', TG: '+228',
  BJ: '+229', GA: '+241', NG: '+234', GH: '+233', KE: '+254',
  FR: '+33', BE: '+32', BR: '+55', IN: '+91',
};
export function dialFor(loc = getLocale()) {
  return DIAL_BY_COUNTRY[loc?.country] || '+237';
}

// ---- localized copy --------------------------------------------------------
const COPY = {
  fr: {
    demo: 'DÉMO',
    balanceLabel: 'SOLDE DÉMO',
    virtualNote: 'Crédits virtuels — pour s’entraîner. Les gains démo ne sont pas réels.',
    refill: '＋ Recréditer la démo',
    refilled: 'Démo recréditée',
    placed: (a) => `Mise démo · ${a}`,
    cashed: (a, m) => `Démo · +${a} @ ${m}`,
    lockedBar: (a) => a,
    lockedBarSub: 'gains démo verrouillés',
    lockedBarCta: 'Débloquer',
    playReal: 'Jouer pour de vrai',
    continueDemo: 'Continuer en démo',
    moreOptions: 'Plus d’options d’inscription',
    signupTitle: 'Créez votre compte en 1 tap',
    signupSub: 'Numéro de téléphone — code par SMS. 30 secondes, pas de mot de passe.',
    // Used while SMS sign-in is off (see hooks/useAuthMethods): no "1 tap" promise.
    signupTitleEmail: 'Créez votre compte',
    signupSubEmail: 'Adresse e-mail et mot de passe — une minute, et le jeu réel est à vous.',
    emailSignup: 'Créer mon compte par e-mail →',
    phoneLabel: 'Numéro de téléphone',
    dialLabel: 'Indicatif',
    phonePlaceholder: '6 12 34 56 78',
    sendCode: 'Recevoir le code',
    sending: 'Envoi…',
    codeLabel: 'Code reçu par SMS',
    verify: 'Vérifier et jouer',
    verifying: 'Vérification…',
    resend: 'Renvoyer le code',
    changeNumber: 'Changer de numéro',
    codeSentTo: (n) => `Code envoyé au ${n}`,
    invalidPhone: 'Entrez un numéro de téléphone valide.',
    invalidCode: 'Entrez le code reçu par SMS.',
    otpErr: 'Impossible d’envoyer le code. Réessayez.',
    verifyErr: 'Code invalide ou expiré.',
    tooMany: 'Trop de tentatives. Patientez quelques secondes avant de réessayer.',
    badNumber: 'Ce numéro n’est pas reconnu. Vérifiez l’indicatif et les chiffres.',
    welcome: 'Compte créé — bienvenue dans la vraie montée.',
    legal: '18+. Jouez de manière responsable.',
    soon: 'Inscription bientôt disponible. En attendant, continuez en démo.',
    variants: {
      win: {
        title: (a) => `Joli ! +${a} en démo`,
        body: 'En vrai, ce retrait aurait été pour vous. Créez un compte et encaissez pour de bon — dépôt & retrait par MoMo / Orange Money.',
      },
      loss: {
        title: 'La tour est tombée.',
        body: 'En démo, ça ne coûte rien — et en vrai non plus tant que vous encaissez à temps. Ouvrez un compte et jouez la vraie montée.',
      },
      milestone: {
        title: 'Vous maîtrisez la démo.',
        body: 'Vous avez le coup de main. Passez au vrai jeu : mêmes tours provablement équitables, vrais gains à la clé.',
      },
      locked: {
        title: (a) => `${a} de gains démo vous attendent`,
        body: 'Ces gains sont virtuels. Débloquez les vrais retraits en créant votre compte — ça prend 30 secondes.',
      },
      exit: {
        title: 'Un dernier tour… pour de vrai ?',
        body: 'Ne partez pas en démo. Créez votre compte, misez petit, encaissez avant la chute. C’est là que ça compte.',
      },
      // Player asked for the real game before winning anything in démo — no
      // winnings to tease, so the copy sells the switch itself. Never invents
      // an amount.
      real: {
        title: 'Passez au jeu réel.',
        body: 'La démo sert à prendre le geste. Les vrais tours sont les mêmes — provablement équitables — mais les gains, eux, se retirent. Dépôt & retrait par MoMo / Orange Money.',
      },
    },
  },

  en: {
    demo: 'DEMO',
    balanceLabel: 'DEMO BALANCE',
    virtualNote: 'Virtual credits — for practice. Demo winnings aren’t real.',
    refill: '＋ Top up demo',
    refilled: 'Demo topped up',
    placed: (a) => `Demo bet · ${a}`,
    cashed: (a, m) => `Demo · +${a} @ ${m}`,
    lockedBar: (a) => a,
    lockedBarSub: 'demo winnings locked',
    lockedBarCta: 'Unlock',
    playReal: 'Play for real',
    continueDemo: 'Keep playing demo',
    moreOptions: 'More sign-up options',
    signupTitle: 'Create your account in 1 tap',
    signupSub: 'Phone number — code by SMS. 30 seconds, no password.',
    signupTitleEmail: 'Create your account',
    signupSubEmail: 'E-mail and password — one minute, and real play is yours.',
    emailSignup: 'Create my account by e-mail →',
    phoneLabel: 'Phone number',
    dialLabel: 'Code',
    phonePlaceholder: '801 234 5678',
    sendCode: 'Get the code',
    sending: 'Sending…',
    codeLabel: 'Code from SMS',
    verify: 'Verify & play',
    verifying: 'Verifying…',
    resend: 'Resend code',
    changeNumber: 'Change number',
    codeSentTo: (n) => `Code sent to ${n}`,
    invalidPhone: 'Enter a valid phone number.',
    invalidCode: 'Enter the code from your SMS.',
    otpErr: 'Couldn’t send the code. Try again.',
    verifyErr: 'Invalid or expired code.',
    tooMany: 'Too many attempts. Wait a few seconds and try again.',
    badNumber: 'That number isn’t recognised. Check the dial code and digits.',
    welcome: 'Account created — welcome to the real ascent.',
    legal: '18+. Play responsibly.',
    soon: 'Sign-up coming soon here. Meanwhile, keep playing demo.',
    variants: {
      win: {
        title: (a) => `Nice! +${a} in demo`,
        body: 'For real, that cashout would’ve been yours. Create an account and cash out for real — deposit & withdraw via MoMo / Orange Money.',
      },
      loss: {
        title: 'The tower fell.',
        body: 'In demo it costs nothing — and for real it doesn’t either, as long as you cash out in time. Open an account and play the real climb.',
      },
      milestone: {
        title: 'You’ve got the demo down.',
        body: 'You’ve got the touch. Step up to the real game: same provably-fair rounds, real winnings on the line.',
      },
      locked: {
        title: (a) => `${a} in demo winnings await`,
        body: 'These winnings are virtual. Unlock real cashouts by creating your account — it takes 30 seconds.',
      },
      exit: {
        title: 'One more round… for real?',
        body: 'Don’t leave on demo. Create your account, stake small, cash out before the fall. That’s where it counts.',
      },
      real: {
        title: 'Step up to the real game.',
        body: 'Demo is for getting the timing right. The real rounds are identical — provably fair — but the winnings actually withdraw. Deposit & withdraw via MoMo / Orange Money.',
      },
    },
  },

  pt: {
    demo: 'DEMO',
    balanceLabel: 'SALDO DEMO',
    virtualNote: 'Créditos virtuais — para treinar. Os ganhos demo não são reais.',
    refill: '＋ Recarregar demo',
    refilled: 'Demo recarregada',
    placed: (a) => `Aposta demo · ${a}`,
    cashed: (a, m) => `Demo · +${a} @ ${m}`,
    lockedBar: (a) => a,
    lockedBarSub: 'ganhos demo bloqueados',
    lockedBarCta: 'Desbloquear',
    playReal: 'Jogar a sério',
    continueDemo: 'Continuar na demo',
    moreOptions: 'Mais opções de registo',
    signupTitle: 'Crie a sua conta num toque',
    signupSub: 'Número de telemóvel — código por SMS. 30 segundos, sem senha.',
    signupTitleEmail: 'Crie a sua conta',
    signupSubEmail: 'E-mail e palavra-passe — um minuto, e o jogo real é seu.',
    emailSignup: 'Criar conta por e-mail →',
    phoneLabel: 'Número de telemóvel',
    dialLabel: 'Indicativo',
    phonePlaceholder: '9 1234 5678',
    sendCode: 'Receber o código',
    sending: 'A enviar…',
    codeLabel: 'Código do SMS',
    verify: 'Verificar e jogar',
    verifying: 'A verificar…',
    resend: 'Reenviar código',
    changeNumber: 'Mudar de número',
    codeSentTo: (n) => `Código enviado para ${n}`,
    invalidPhone: 'Introduza um número válido.',
    invalidCode: 'Introduza o código do SMS.',
    otpErr: 'Não foi possível enviar o código. Tente de novo.',
    verifyErr: 'Código inválido ou expirado.',
    tooMany: 'Demasiadas tentativas. Aguarde alguns segundos.',
    badNumber: 'Número não reconhecido. Verifique o indicativo e os dígitos.',
    welcome: 'Conta criada — bem-vindo à subida a sério.',
    legal: '18+. Jogue com responsabilidade.',
    soon: 'Registo em breve aqui. Entretanto, continue na demo.',
    variants: {
      win: {
        title: (a) => `Boa! +${a} na demo`,
        body: 'A sério, esse cashout seria seu. Crie uma conta e levante a sério — depósito e levantamento via MoMo / Orange Money.',
      },
      loss: {
        title: 'A torre caiu.',
        body: 'Na demo não custa nada — e a sério também não, desde que levante a tempo. Abra uma conta e jogue a subida a sério.',
      },
      milestone: {
        title: 'Já domina a demo.',
        body: 'Apanhou o jeito. Passe ao jogo a sério: as mesmas rondas comprovadamente justas, ganhos reais em jogo.',
      },
      locked: {
        title: (a) => `${a} em ganhos demo à espera`,
        body: 'Estes ganhos são virtuais. Desbloqueie levantamentos reais criando a sua conta — leva 30 segundos.',
      },
      exit: {
        title: 'Mais uma ronda… a sério?',
        body: 'Não saia na demo. Crie a conta, aposte pouco, levante antes da queda. É aí que conta.',
      },
      real: {
        title: 'Passe ao jogo a sério.',
        body: 'A demo serve para apanhar o timing. As rondas a sério são iguais — comprovadamente justas — mas os ganhos levantam-se mesmo. Depósito e levantamento via MoMo / Orange Money.',
      },
    },
  },
};

export function demoCopy(loc = getLocale()) {
  return COPY[langOf(loc)] || COPY.fr;
}

// Supabase auth errors arrive in ENGLISH from the API. The funnel is the first
// thing a guest ever reads, so nothing English is allowed to leak into it —
// map the handful of shapes that actually occur onto localized copy, and fall
// back to the generic localized message for everything else. `kind` picks the
// right generic: 'send' (OTP request) or 'verify' (code check).
export function authErrMsg(raw, dc, kind = 'send') {
  const m = String(raw || '').toLowerCase();
  if (/rate|too many|seconds|security purposes/.test(m)) return dc.tooMany;
  if (/unsupported|provider|not enabled|disabled|sms/.test(m)) return dc.soon;
  if (/invalid.*(phone|number)|phone.*invalid|e164|not.*valid.*number/.test(m)) return dc.badNumber;
  if (/expired|invalid|incorrect|token/.test(m)) return kind === 'verify' ? dc.verifyErr : dc.otpErr;
  return kind === 'verify' ? dc.verifyErr : dc.otpErr;
}

export default { DEMO_KEYS, demoStart, langOf, dialFor, demoCopy, authErrMsg };
