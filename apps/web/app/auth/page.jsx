'use client';
/* AURUM — Auth screen.
   Phone/OTP first (Supabase auth.signInWithOtp with phone — right for the MoMo /
   Orange Money market), with an e-mail + password fallback tab. Sign in + sign up.
   Optional referral capture from ?ref=. Mobile-first, minimal friction.

   Built entirely on the AURUM foundation: .pp-* classes + @/components/ui.
   Money never moves here — this screen only establishes the Supabase session. */
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { getSupabase } from '@/lib/supabase/client';
import { ageFromDob, isAdultDob } from '@/lib/validation';
import { reportSignal, applyReferral } from '@/lib/fingerprint';
import { sendAttribution } from '@/lib/attribution';
import { useAuth } from '@/hooks/useAuth';
import { useAuthMethods } from '@/hooks/useAuthMethods';
import { Tabs, Input, Button, Badge, useToast } from '@/components/ui';
import { Reveal } from '@/components/motion/Reveal';
import styles from './page.module.css';

// The ascent — three editorial pillars shown in the monument column.
const PILLARS = [
  { i: '01', lead: 'Provablement équitable', rest: ' — vérifiez chaque tour, graine et hash.' },
  { i: '02', lead: 'Dépôt & retrait instantané', rest: ' — MoMo & Orange Money.' },
  { i: '03', lead: 'Encaissez avant la chute', rest: ' — vous fixez le sommet.' },
];

const REDIRECT_TO = '/play';
const REF_STORAGE_KEY = 'pp_ref';

// Francophone / Mobile-Money markets first. Cameroun default.
const DIAL_CODES = [
  { value: '+237', label: '🇨🇲 +237' },
  { value: '+225', label: '🇨🇮 +225' },
  { value: '+221', label: '🇸🇳 +221' },
  { value: '+226', label: '🇧🇫 +226' },
  { value: '+223', label: '🇲🇱 +223' },
  { value: '+228', label: '🇹🇬 +228' },
  { value: '+229', label: '🇧🇯 +229' },
  { value: '+241', label: '🇬🇦 +241' },
  { value: '+242', label: '🇨🇬 +242' },
  { value: '+243', label: '🇨🇩 +243' },
  { value: '+33', label: '🇫🇷 +33' },
];

// Block school/business domains on e-mail signup (preserved from the legacy screen).
function isLikelyBusinessEmail(email) {
  const domain = (email.split('@')[1] || '').toLowerCase();
  return /(edu|school|college|university|ac\.\w+|\.gov|\.mil)$/i.test(domain);
}

// national digits -> E.164 (strip spaces, punctuation and a single leading 0)
function toE164(dial, national) {
  const digits = String(national).replace(/[^\d]/g, '').replace(/^0+/, '');
  return `${dial}${digits}`;
}

function AuthPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const { user, loading: authLoading } = useAuth();

  // E-mail first while SMS is not wired; phone takes over the moment Supabase
  // reports the SMS provider on (see hooks/useAuthMethods). A visitor who picked
  // a tab themself keeps it.
  const methods = useAuthMethods();
  const [method, setMethod] = useState('email'); // 'phone' | 'email'
  const pickedMethod = useRef(false);
  useEffect(() => {
    if (pickedMethod.current) return;
    if (methods.phone === true) setMethod('phone');
    if (methods.phone === false) setMethod('email');
  }, [methods.phone]);
  const [mode, setMode] = useState('signin'); // 'signin' | 'signup'

  // shared
  const [username, setUsername] = useState('');
  const [referral, setReferral] = useState('');
  const [dob, setDob] = useState(''); // date-of-birth (ISO 'YYYY-MM-DD'), signup only

  // Bound the date picker to plausible values: no future dates, nothing before 1900.
  // (The real ">= 18" decision is isAdultDob — max just keeps the native UI sane.)
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);

  // phone flow
  const [dial, setDial] = useState('+237');
  const [phone, setPhone] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [code, setCode] = useState('');

  // email flow
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Honour ?mode=signup. The demo → signup funnel's fallback link ("Plus
  // d'options d'inscription") points here with mode=signup; without this the
  // guest landed on the SIGN-IN screen and their OTP went out with
  // shouldCreateUser:false — i.e. the escape hatch out of the funnel couldn't
  // create an account at all.
  useEffect(() => {
    const m = searchParams.get('mode');
    if (m === 'signup' || m === 'signin') setMode(m);
  }, [searchParams]);

  // Capture ?ref= (persist across the OTP round-trip / email confirmation).
  useEffect(() => {
    const fromUrl = searchParams.get('ref');
    if (fromUrl) {
      setReferral(fromUrl);
      try {
        localStorage.setItem(REF_STORAGE_KEY, fromUrl);
      } catch {}
    } else {
      let saved = '';
      try {
        saved = localStorage.getItem(REF_STORAGE_KEY) || '';
      } catch {}
      // Repli sur le cookie posé par /r/<code> : un joueur venu d'un lien
      // WhatsApp qui navigue (accueil → jouer → inscription) perdait sinon son
      // parrain dès que ?ref= disparaissait de l'URL.
      if (!saved && typeof document !== 'undefined') {
        const m = document.cookie.match(/(?:^|;\s*)pp_ref=([^;]+)/);
        if (m) {
          try {
            saved = decodeURIComponent(m[1]);
          } catch {
            saved = m[1];
          }
        }
      }
      if (saved) setReferral(saved);
    }
  }, [searchParams]);

  // Already signed in → straight to the game.
  useEffect(() => {
    if (!authLoading && user) router.replace(REDIRECT_TO);
  }, [authLoading, user, router]);

  const signupMeta = useMemo(() => {
    const data = {};
    if (username.trim()) data.username = username.trim();
    if (referral.trim()) data.referral_code = referral.trim();
    // date_of_birth rides in the auth metadata → the DB trigger (migration 0006)
    // re-checks >= 18 server-side and persists it to profiles. Harmless extra
    // metadata on stacks where the column/trigger isn't migrated yet.
    if (isAdultDob(dob)) data.date_of_birth = dob;
    return data;
  }, [username, referral, dob]);

  // Client-side 18+ gate for the SIGNUP forms. Returns true (and sets a clear
  // French error) when the DOB is missing / invalid / under 18 — callers bail
  // before ever touching Supabase, so no under-age OTP or account request goes out.
  const blockedByAge = () => {
    if (mode !== 'signup') return false;
    if (!dob) {
      setError('Veuillez indiquer votre date de naissance.');
      return true;
    }
    const age = ageFromDob(dob);
    if (age === null) {
      setError('Entrez une date de naissance valide.');
      return true;
    }
    if (age < 18) {
      setError('Vous devez avoir 18 ans ou plus pour créer un compte.');
      return true;
    }
    return false;
  };

  const resetFeedback = () => {
    setError('');
    setNotice('');
  };

  const goToApp = (kind = 'login') => {
    // Anti-abus : capture l'empreinte device+IP dès l'établissement de la session,
    // et applique le code de parrainage AVEC l'empreinte (le serveur vérifie
    // auto-parrainage / même appareil / même IP). Tout est fire-and-forget.
    const ref = referral.trim();
    reportSignal(kind);
    if (ref) applyReferral(ref);
    // Attribution : on envoie le PREMIER CONTACT mémorisé (campagne, click id
    // publicitaire, code ambassadeur du lien) à l'instant même où la session
    // existe, pour qu'il soit écrit CÔTÉ SERVEUR sur le profil. Sans cet appel
    // ici, l'attribution attendrait le prochain montage de <Attribution/> — et
    // une inscription abandonnée en route ne serait rattachée à rien.
    sendAttribution();
    try {
      localStorage.removeItem(REF_STORAGE_KEY);
    } catch {}
    router.replace(REDIRECT_TO);
    router.refresh();
  };

  const requireClient = () => {
    const sb = getSupabase();
    if (!sb) {
      setError("Service d'authentification indisponible. Réessayez plus tard.");
      return null;
    }
    return sb;
  };

  // ---- Phone / OTP ---------------------------------------------------------
  const sendOtp = async (e) => {
    e?.preventDefault();
    resetFeedback();
    const sb = requireClient();
    if (!sb) return;

    const e164 = toE164(dial, phone);
    if (e164.replace(/\D/g, '').length < 8) {
      setError('Entrez un numéro de téléphone valide.');
      return;
    }
    if (blockedByAge()) return;

    setLoading(true);
    const { error: err } = await sb.auth.signInWithOtp({
      phone: e164,
      options: {
        shouldCreateUser: mode === 'signup',
        ...(mode === 'signup' ? { data: signupMeta } : {}),
      },
    });
    setLoading(false);

    if (err) {
      // Supabase returns this when signing in a number that has no account yet.
      if (/signups? not allowed|not found|no user/i.test(err.message)) {
        setError("Aucun compte pour ce numéro. Créez un compte d'abord.");
      } else {
        setError(err.message || "Impossible d'envoyer le code.");
      }
      return;
    }
    setOtpSent(true);
    setNotice(`Code envoyé par SMS au ${e164}.`);
    toast.info('Code envoyé par SMS');
  };

  const verifyOtp = async (e) => {
    e?.preventDefault();
    resetFeedback();
    const sb = requireClient();
    if (!sb) return;

    const token = code.replace(/\D/g, '');
    if (token.length < 4) {
      setError('Entrez le code reçu par SMS.');
      return;
    }

    setLoading(true);
    const { error: err } = await sb.auth.verifyOtp({
      phone: toE164(dial, phone),
      token,
      type: 'sms',
    });
    setLoading(false);

    if (err) {
      setError(err.message || 'Code invalide ou expiré.');
      return;
    }
    toast.success('Connexion réussie');
    goToApp(mode === 'signup' ? 'signup' : 'login');
  };

  const resetPhoneStep = () => {
    setOtpSent(false);
    setCode('');
    resetFeedback();
  };

  // ---- E-mail / password ---------------------------------------------------
  const submitEmail = async (e) => {
    e?.preventDefault();
    resetFeedback();
    const sb = requireClient();
    if (!sb) return;

    const mail = email.trim();
    if (!mail || !password) {
      setError('Renseignez votre e-mail et votre mot de passe.');
      return;
    }

    if (mode === 'signup') {
      if (isLikelyBusinessEmail(mail)) {
        setError('Utilisez un e-mail personnel (Gmail, Outlook, Yahoo…), pas une adresse scolaire/pro.');
        return;
      }
      if (password.length < 6) {
        setError('Le mot de passe doit contenir au moins 6 caractères.');
        return;
      }
      if (blockedByAge()) return;
      setLoading(true);
      const { data, error: err } = await sb.auth.signUp({
        email: mail,
        password,
        options: {
          data: signupMeta,
          emailRedirectTo: typeof window !== 'undefined' ? `${window.location.origin}${REDIRECT_TO}` : undefined,
        },
      });
      setLoading(false);
      if (err) {
        setError(err.message || 'Inscription impossible.');
        return;
      }
      // Email-confirmation on → no session yet; confirmation off → session present.
      if (data?.session) {
        toast.success('Compte créé');
        goToApp('signup');
      } else {
        setNotice('Compte créé ! Vérifiez votre e-mail pour confirmer votre adresse.');
        toast.success('Vérifiez votre e-mail');
      }
      return;
    }

    // sign in
    setLoading(true);
    const { error: err } = await sb.auth.signInWithPassword({ email: mail, password });
    setLoading(false);
    if (err) {
      setError(/invalid login/i.test(err.message) ? 'E-mail ou mot de passe incorrect.' : err.message);
      return;
    }
    toast.success('Connexion réussie');
    goToApp('login');
  };

  const forgotPassword = async () => {
    resetFeedback();
    const sb = requireClient();
    if (!sb) return;
    const mail = email.trim();
    if (!mail) {
      setError('Entrez votre e-mail pour réinitialiser le mot de passe.');
      return;
    }
    setLoading(true);
    const { error: err } = await sb.auth.resetPasswordForEmail(mail, {
      redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/auth` : undefined,
    });
    setLoading(false);
    if (err) {
      setError(err.message || 'Envoi impossible.');
      return;
    }
    setNotice('E-mail de réinitialisation envoyé. Consultez votre boîte de réception.');
    toast.info('E-mail de réinitialisation envoyé');
  };

  // ---- switches ------------------------------------------------------------
  const switchMethod = (m) => {
    pickedMethod.current = true;
    setMethod(m);
    resetPhoneStep();
    resetFeedback();
  };
  const switchMode = (m) => {
    setMode(m);
    resetPhoneStep();
    resetFeedback();
  };

  const isSignup = mode === 'signup';
  const title = isSignup ? 'Rejoignez la montée.' : 'Bon retour.';
  const titleUp = isSignup ? 'Bienvenue' : 'Vous nous avez manqué';
  const subtitle = isSignup
    ? 'Créez votre compte, fixez votre sommet et encaissez avant la chute. Chaque tour est provablement équitable.'
    : 'Connectez-vous pour reprendre le jeu. Vérifiez la graine, choisissez votre sommet, encaissez avant la chute.';

  return (
    <main className={`${styles.screen} pp-atmos`}>
      <div className={styles.split}>
        {/* ==================== MONUMENT (editorial left) ==================== */}
        <section className={styles.monument}>
          <Reveal as="div" className={styles.eyebrowRow}>
            {/* Real logo PNG — never SVG/CSS (foundation rule). */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className={styles.mark}
              src="/brand/icon-transparent-w96.png"
              alt=""
              width={26}
              height={26}
              aria-hidden="true"
            />
            <span className="pp-eyebrow">Provablement équitable</span>
          </Reveal>

          <div className={styles.head}>
            <Reveal as="h1" variant="up" delay={80} className={styles.title}>
              <span className={styles.up}>{titleUp}</span>
              {title}
            </Reveal>
            <Reveal as="p" delay={170} className={styles.lede}>{subtitle}</Reveal>
          </div>

          <Reveal as="ul" variant="stagger" className={styles.pillars} threshold={0.05}>
            {PILLARS.map((p, idx) => (
              <li key={p.i} className={styles.pillar} style={{ '--i': idx }}>
                <span className={styles.pIdx}>{p.i}</span>
                <span>
                  <b>{p.lead}</b>{p.rest}
                </span>
              </li>
            ))}
          </Reveal>
        </section>

        {/* ==================== ACCESS (form, right) ==================== */}
        <Reveal as="section" variant="up" delay={120} className={styles.access}>
          <div className={styles.accessTop}>
            <span className={styles.accessKicker}>{isSignup ? 'Créer un compte' : 'Se connecter'}</span>
            {referral && (
              <Badge tone="gold" dot>
                Parrainage&nbsp;: <span className="pp-mono">{referral}</span>
              </Badge>
            )}
          </div>

          {/* Two doors only when both open. While SMS is off, a Phone tab is a
              door painted on a wall — it is not offered at all. */}
          {methods.phone !== false && (
            <Tabs
              full
              ariaLabel="Méthode de connexion"
              value={method}
              onChange={switchMethod}
              items={[
                { value: 'phone', label: 'Téléphone' },
                { value: 'email', label: 'E-mail' },
              ]}
            />
          )}

          {error && (
            <div className={`${styles.alert} ${styles.alertError}`} role="alert">
              <span className={styles.alertIcon} aria-hidden="true">⚠</span>
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className={`${styles.alert} ${styles.alertOk}`} role="status">
              <span className={styles.alertIcon} aria-hidden="true">✓</span>
              <span>{notice}</span>
            </div>
          )}

          {/* ---------------- PHONE / OTP ---------------- */}
          {method === 'phone' && !otpSent && (
            <form className={styles.form} onSubmit={sendOtp} noValidate>
              {isSignup && (
                <Input
                  label="Pseudo (optionnel)"
                  placeholder="ex. TowerKing"
                  autoComplete="nickname"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              )}
              {isSignup && (
                <Input
                  label="Date de naissance"
                  type="date"
                  autoComplete="bday"
                  max={todayIso}
                  min="1900-01-01"
                  value={dob}
                  onChange={(e) => setDob(e.target.value)}
                  hint="Réservé aux 18 ans et plus."
                  required
                />
              )}
              <div className={styles.phoneRow}>
                <div className="pp-field">
                  <label className="pp-label" htmlFor="dial">Indicatif</label>
                  <select
                    id="dial"
                    className="pp-select"
                    value={dial}
                    onChange={(e) => setDial(e.target.value)}
                    aria-label="Indicatif pays"
                  >
                    {DIAL_CODES.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </div>
                <Input
                  label="Numéro de téléphone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel-national"
                  placeholder="6 12 34 56 78"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
              <Button type="submit" variant="gold" size="lg" block loading={loading}>
                {loading ? 'Envoi…' : 'Recevoir le code'}
              </Button>
              <p className={styles.hint}>Un code de vérification vous sera envoyé par SMS.</p>
            </form>
          )}

          {method === 'phone' && otpSent && (
            <form className={styles.form} onSubmit={verifyOtp} noValidate>
              <p className={styles.otpSentTo}>
                Entrez le code envoyé au <b>{toE164(dial, phone)}</b>
              </p>
              <Input
                label="Code de vérification"
                className={styles.otpInput}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="••••••"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                autoFocus
              />
              <Button type="submit" variant="gold" size="lg" block loading={loading}>
                {loading ? 'Vérification…' : 'Vérifier et continuer'}
              </Button>
              <div className={styles.metaRow}>
                <button type="button" className={styles.link} onClick={sendOtp} disabled={loading}>
                  Renvoyer le code
                </button>
                <button type="button" className={styles.link} onClick={resetPhoneStep}>
                  Changer de numéro
                </button>
              </div>
            </form>
          )}

          {/* ---------------- E-MAIL / PASSWORD ---------------- */}
          {method === 'email' && (
            <form className={styles.form} onSubmit={submitEmail} noValidate>
              {isSignup && (
                <Input
                  label="Pseudo (optionnel)"
                  placeholder="ex. TowerKing"
                  autoComplete="nickname"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              )}
              {isSignup && (
                <Input
                  label="Date de naissance"
                  type="date"
                  autoComplete="bday"
                  max={todayIso}
                  min="1900-01-01"
                  value={dob}
                  onChange={(e) => setDob(e.target.value)}
                  hint="Réservé aux 18 ans et plus."
                  required
                />
              )}
              <Input
                label="Adresse e-mail"
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="vous@exemple.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <div className={`pp-field ${styles.pwWrap}`}>
                <label className="pp-label" htmlFor="password">Mot de passe</label>
                <input
                  id="password"
                  className="pp-input"
                  type={showPw ? 'text' : 'password'}
                  autoComplete={isSignup ? 'new-password' : 'current-password'}
                  placeholder={isSignup ? '6 caractères minimum' : 'Votre mot de passe'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className={styles.pwToggle}
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                >
                  {showPw ? '🙈' : '👁'}
                </button>
              </div>

              <Button type="submit" variant="gold" size="lg" block loading={loading}>
                {loading ? 'Un instant…' : isSignup ? 'Créer mon compte' : 'Se connecter'}
              </Button>

              {!isSignup && (
                <div className={styles.metaRow}>
                  <button type="button" className={styles.link} onClick={forgotPassword} disabled={loading}>
                    Mot de passe oublié&nbsp;?
                  </button>
                </div>
              )}
            </form>
          )}

          {/* ---------------- mode toggle + legal ---------------- */}
          <div className={styles.foot}>
            <p className={styles.footText}>
              {isSignup ? 'Vous avez déjà un compte ? ' : 'Pas encore de compte ? '}
              <button
                type="button"
                className={styles.link}
                onClick={() => switchMode(isSignup ? 'signin' : 'signup')}
              >
                {isSignup ? 'Se connecter' : 'Créer un compte'}
              </button>
            </p>

            <p className={styles.legal}>
              Réservé aux 18 ans et plus. Jouez de manière responsable. En continuant, vous
              acceptez nos conditions d'utilisation. Chaque tour est provablement équitable.
            </p>

            <Link href="/" className={styles.homeLink}>← Retour à l'accueil</Link>
          </div>
        </Reveal>
      </div>
    </main>
  );
}

export default function AuthPageRoute() {
  return (
    <Suspense fallback={<main className="pp-atmos" style={{ minHeight: '100dvh' }} />}>
      <AuthPage />
    </Suspense>
  );
}
