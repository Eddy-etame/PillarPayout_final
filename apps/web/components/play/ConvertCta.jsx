'use client';
// ============================================================================
// ConvertCta — the demo → signup conversion moment.
//
// A single modal shown at emotional peaks (win / loss / milestone / locked /
// exit). Headline + body are LOCALIZED off the player's locale language
// (lib/demo copy). One-tap phone/OTP signup is the default path — the guest
// creates their account without leaving the game; a link falls back to the full
// /auth screen. Assertive but classy: never blocks demo play, always offers a
// "keep playing demo" out. Money amounts arrive pre-formatted (locale-correct).
//
// THE GUEST SHARE. A guest who declines the account is not a dead end — they
// are still a person with a WhatsApp group. The share row at the foot lets them
// pass the link on without signing up. Two rules it will not bend:
//   • it is a FOOTER, never a competing call to action — signup stays the offer;
//   • the message it writes says DÉMO, in words, inside the text the recipient
//     actually reads. A guest has no referral code, so the link is the bare
//     domain marked ?src=partage — we never mint a code that doesn't exist.
// ============================================================================
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { getSupabase } from '@/lib/supabase/client';
import { reportSignal } from '@/lib/fingerprint';
import { track } from '@/lib/analytics';
import { useAuthMethods } from '@/hooks/useAuthMethods';
import { demoCopy, dialFor, authErrMsg } from '@/lib/demo';
import { isAdultDob, AGE_STORAGE } from '@/lib/validation';
import { buildWinShare, canNativeShare, shareOrCopy } from '@/lib/share';
import { Modal, Button, Badge, useToast } from '@/components/ui';
import styles from './convert.module.css';

const DIAL_CODES = [
  { value: '+237', label: '🇨🇲 +237' },
  { value: '+225', label: '🇨🇮 +225' },
  { value: '+221', label: '🇸🇳 +221' },
  { value: '+234', label: '🇳🇬 +234' },
  { value: '+233', label: '🇬🇭 +233' },
  { value: '+254', label: '🇰🇪 +254' },
  { value: '+226', label: '🇧🇫 +226' },
  { value: '+223', label: '🇲🇱 +223' },
  { value: '+228', label: '🇹🇬 +228' },
  { value: '+229', label: '🇧🇯 +229' },
  { value: '+241', label: '🇬🇦 +241' },
  { value: '+33', label: '🇫🇷 +33' },
  { value: '+32', label: '🇧🇪 +32' },
  { value: '+55', label: '🇧🇷 +55' },
  { value: '+91', label: '🇮🇳 +91' },
];

const toE164 = (dial, national) =>
  `${dial}${String(national).replace(/[^\d]/g, '').replace(/^0+/, '')}`;

export default function ConvertCta({ open, variant = 'win', amount = '', mult = '', loc, onClose, onConverted }) {
  const dc = demoCopy(loc);
  const toast = useToast();
  const { phone: phoneAuth } = useAuthMethods();
  const smsOff = phoneAuth === false;

  const [dial, setDial] = useState(() => dialFor(loc));
  const [phone, setPhone] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Reset the form each time a fresh CTA opens; align the dial to the locale.
  useEffect(() => {
    if (!open) return;
    setDial(dialFor(loc));
    setOtpSent(false);
    setCode('');
    setError('');
    setNotice('');
    track('demo_cta_shown', { variant, country: loc?.country, currency: loc?.currency });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, variant]);

  const v = (dc.variants && dc.variants[variant]) || dc.variants.win;
  const title = typeof v.title === 'function' ? v.title(amount) : v.title;

  const sendOtp = async (e) => {
    e?.preventDefault();
    setError('');
    setNotice('');
    const sb = getSupabase();
    if (!sb) {
      setError(dc.soon);
      return;
    }
    const e164 = toE164(dial, phone);
    if (e164.replace(/\D/g, '').length < 8) {
      setError(dc.invalidPhone);
      return;
    }
    setLoading(true);
    track('demo_cta_otp_send', { variant, country: loc?.country });
    // Carry the DOB captured by the 18+ interstitial (AgeGate) into the signup
    // metadata → the DB trigger (migration 0006) re-enforces >= 18 server-side.
    // This funnel is only reachable after that gate cleared, so a valid adult DOB
    // is expected here; guard anyway (fail-closed) rather than send a bare signup.
    let ageMeta = {};
    try {
      const savedDob = localStorage.getItem(AGE_STORAGE.dob);
      if (isAdultDob(savedDob)) ageMeta = { date_of_birth: savedDob };
    } catch {}
    const { error: err } = await sb.auth.signInWithOtp({
      phone: e164,
      options: { shouldCreateUser: true, data: ageMeta },
    });
    setLoading(false);
    if (err) {
      setError(authErrMsg(err.message, dc, 'send'));
      return;
    }
    setOtpSent(true);
    // The inline banner sits two lines above the code field — a toast on top of
    // it is the same sentence twice in one glance. Banner only.
    setNotice(dc.codeSentTo(e164));
  };

  const verifyOtp = async (e) => {
    e?.preventDefault();
    setError('');
    const sb = getSupabase();
    if (!sb) {
      setError(dc.soon);
      return;
    }
    const token = code.replace(/\D/g, '');
    if (token.length < 4) {
      setError(dc.invalidCode);
      return;
    }
    setLoading(true);
    const { error: err } = await sb.auth.verifyOtp({ phone: toE164(dial, phone), token, type: 'sms' });
    setLoading(false);
    if (err) {
      setError(authErrMsg(err.message, dc, 'verify'));
      return;
    }
    reportSignal('signup');
    track('demo_cta_converted', { variant, country: loc?.country, currency: loc?.currency });
    toast.success(dc.welcome);
    onConverted?.();
  };

  // Le partage invité. `demo: true` n'est pas un drapeau d'interface : il change
  // le TEXTE ENVOYÉ, qui est la seule chose que le destinataire verra jamais.
  const shareDemo = async () => {
    const payload = buildWinShare({
      multiplier: variant === 'win' ? mult : '',
      payout: variant === 'win' ? amount : '',
      demo: true,
    });
    track('share_guest_click', { variant, native: canNativeShare() });
    const result = await shareOrCopy(payload, { where: 'convert_cta' });
    if (result === 'copied') toast.success('Message et lien copiés — collez-les sur WhatsApp.');
    else if (result === 'failed') toast.error('Partage impossible sur cet appareil.');
  };

  const dialOptions = useMemo(() => {
    // Float the locale's own dial code to the top of the list.
    const mine = dialFor(loc);
    const rest = DIAL_CODES.filter((c) => c.value !== mine);
    const own = DIAL_CODES.find((c) => c.value === mine);
    return own ? [own, ...rest] : DIAL_CODES;
  }, [loc]);

  return (
    <Modal open={open} onClose={onClose} closeLabel={dc.continueDemo}>
      <div className={`${styles.wrap} ${styles[variant] || ''}`}>
        {/* The DÉMO chip labels the MODE, not the outcome — it stays molten gold
            in every variant so a guest never has to re-read it, and it hugs its
            own text (the modal body is a column flexbox, which would otherwise
            stretch the pill into a full-width bar). */}
        <Badge tone="gold" dot className={styles.demoChip}>
          {dc.demo}
        </Badge>

        <h2 className={styles.title}>{title}</h2>
        <p className={styles.body}>{v.body}</p>

        <div className={styles.signup}>
          <div className={styles.signupHead}>
            <span className={styles.signupTitle}>{smsOff ? dc.signupTitleEmail : dc.signupTitle}</span>
            <span className={styles.signupSub}>{smsOff ? dc.signupSubEmail : dc.signupSub}</span>
          </div>

          {error && (
            <div className={styles.alertErr} role="alert">
              <span aria-hidden="true">⚠</span> {error}
            </div>
          )}
          {notice && !error && (
            <div className={styles.alertOk} role="status">
              <span aria-hidden="true">✓</span> {notice}
            </div>
          )}

          {smsOff ? (
            // SMS sign-in is not switched on in Supabase: the phone form would
            // only ever answer "bientôt disponible". Send the guest straight to
            // the door that works; the phone form returns by itself once the
            // SMS provider is enabled.
            <Link href="/auth?mode=signup" className="pp-btn pp-btn--gold pp-btn--lg pp-btn--block" onClick={() => track('demo_cta_email_route', { variant })}>
              {dc.emailSignup}
            </Link>
          ) : !otpSent ? (
            <form className={styles.form} onSubmit={sendOtp} noValidate>
              <div className={styles.phoneRow}>
                <div className={styles.dialField}>
                  <label className="pp-label" htmlFor="cta-dial">{dc.dialLabel}</label>
                  <select
                    id="cta-dial"
                    className="pp-select"
                    value={dial}
                    onChange={(e) => setDial(e.target.value)}
                    aria-label={dc.dialLabel}
                  >
                    {dialOptions.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </div>
                <div className={styles.numField}>
                  <label className="pp-label" htmlFor="cta-phone">{dc.phoneLabel}</label>
                  <input
                    id="cta-phone"
                    className="pp-input"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel-national"
                    placeholder={dc.phonePlaceholder}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    autoFocus
                  />
                </div>
              </div>
              <Button type="submit" variant="gold" size="lg" block loading={loading}>
                {loading ? dc.sending : dc.sendCode}
              </Button>
            </form>
          ) : (
            <form className={styles.form} onSubmit={verifyOtp} noValidate>
              <div className="pp-field">
                <label className="pp-label" htmlFor="cta-code">{dc.codeLabel}</label>
                <input
                  id="cta-code"
                  className={`pp-input ${styles.codeInput}`}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="••••••"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  autoFocus
                />
              </div>
              <Button type="submit" variant="gold" size="lg" block loading={loading}>
                {loading ? dc.verifying : dc.verify}
              </Button>
              <div className={styles.metaRow}>
                <button type="button" className={styles.link} onClick={sendOtp} disabled={loading}>
                  {dc.resend}
                </button>
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => {
                    setOtpSent(false);
                    setCode('');
                    setError('');
                    setNotice('');
                  }}
                >
                  {dc.changeNumber}
                </button>
              </div>
            </form>
          )}

          <div className={styles.foot}>
            {!smsOff && (
              <Link href="/auth?mode=signup" className={styles.moreLink}>
                {dc.moreOptions}
              </Link>
            )}
            <button type="button" className={styles.ghostLink} onClick={onClose}>
              {dc.continueDemo}
            </button>
          </div>
          <p className={styles.legal}>{dc.legal}</p>
        </div>

        {/* ---- Partage invité ----
               Sous le bloc d'inscription, pas à côté : c'est une sortie de
               secours pour la croissance, pas une deuxième offre. Le libellé dit
               « gains démo » et le message envoyé le dit aussi. */}
        <div className={styles.shareRow}>
          <span className={styles.shareNote}>
            {variant === 'win'
              ? 'Ces gains sont des gains démo — mais le lien, lui, est bien réel.'
              : 'Vous pouvez déjà faire découvrir le jeu autour de vous.'}
          </span>
          <button type="button" className={styles.shareBtn} onClick={shareDemo}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="18" cy="5" r="3" />
              <circle cx="6" cy="12" r="3" />
              <circle cx="18" cy="19" r="3" />
              <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
            </svg>
            Partager le lien
          </button>
        </div>
      </div>
    </Modal>
  );
}
