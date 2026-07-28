'use client';

// AURUM — Legal screen: Conditions d'utilisation, Confidentialité, Jeu responsable.
// Ported from Step3_Frontend_Development/src/pages/Legal/{TermsPage,PrivacyPage}.tsx
// (every real clause preserved) and rebuilt on the AURUM foundation.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui';
import s from './legal.module.css';

const LAST_UPDATED = '22 juillet 2026';

const TABS = [
  { value: 'terms', label: 'Conditions' },
  { value: 'privacy', label: 'Confidentialité' },
  { value: 'responsible', label: 'Jeu responsable' },
];
const VALID = new Set(TABS.map((t) => t.value));

export default function LegalPage() {
  const [tab, setTab] = useState('terms');

  // Deep-link support: /legal#privacy, /legal#responsible …
  useEffect(() => {
    const fromHash = () => {
      const h = (window.location.hash || '').replace('#', '');
      if (VALID.has(h)) setTab(h);
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, []);

  const onChange = (v) => {
    setTab(v);
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', `#${v}`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <main className={s.page}>
      {/* Hero — editorial, left-aligned, monumental */}
      <header className={s.hero}>
        <div className="pp-container">
          <p className="pp-eyebrow">Cadre légal · PillarPayout</p>
          <h1 className={s.title}>
            Transparence
            <br />
            <span className={s.titleAccent}>&amp; confiance</span>
          </h1>
          <p className={s.lead}>
            PillarPayout est une plateforme de jeu en argent réel, provablement équitable, avec un
            avantage de la maison affiché et vérifiable. Voici comment nous vous protégeons,
            protégeons vos données, et vous aidons à jouer de façon responsable.
          </p>
          <div className={s.meta}>
            <Badge tone="gold" dot>
              Mis à jour le {LAST_UPDATED}
            </Badge>
            <Badge tone="crash">18+</Badge>
            <Badge tone="mint">Provablement équitable</Badge>
          </div>
        </div>
      </header>

      {/* Editorial two-column: sticky document index + reading column */}
      <div className={`pp-container ${s.layout}`}>
        <aside className={s.rail}>
          <nav className={s.index} role="tablist" aria-label="Documents légaux">
            {TABS.map((t, i) => {
              const active = tab === t.value;
              return (
                <button
                  key={t.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`${s.indexItem} ${active ? s.isActive : ''}`.trim()}
                  onClick={() => onChange(t.value)}
                >
                  <span className={s.indexNum}>{String(i + 1).padStart(2, '0')}</span>
                  <span className={s.indexText}>{t.label}</span>
                </button>
              );
            })}
          </nav>
          <div className={s.railFoot}>
            <p className={s.railNote}>Une question sur ces documents ?</p>
            <a className={s.railMail} href="mailto:support@pillarpayout.cm">
              support@pillarpayout.cm
            </a>
          </div>
        </aside>

        <div key={tab} className={s.reading}>
          {tab === 'terms' && <Terms />}
          {tab === 'privacy' && <Privacy />}
          {tab === 'responsible' && <Responsible />}

          <p className={s.contact}>
            Une question sur ce document ? Écrivez à{' '}
            <a href="mailto:support@pillarpayout.cm">support@pillarpayout.cm</a> ou passez par
            le support in-app. © {new Date().getFullYear()} PillarPayout · Cameroun · 18+
          </p>
        </div>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ Terms */
function Terms() {
  return (
    <div>
      <p className={`pp-mono pp-dim ${s.updated}`}>CONDITIONS D&apos;UTILISATION</p>

      <div className={s.section}>
        <h2>Acceptation</h2>
        <p>
          Veuillez lire attentivement ces conditions avant d&apos;utiliser PillarPayout. En
          créant un compte ou en plaçant une mise, vous acceptez l&apos;intégralité des
          conditions ci-dessous. Si vous n&apos;êtes pas d&apos;accord, n&apos;utilisez pas le service.
        </p>
      </div>

      <div className={s.section}>
        <h2>Vos engagements</h2>
        <ul className={s.list}>
          <li>Utilisez le service de manière <b>légale et responsable</b>.</li>
          <li>
            Les comptes sont <b>personnels</b> — gardez vos identifiants confidentiels et sécurisés.
          </li>
          <li>Un seul compte par personne ; les comptes multiples ou frauduleux sont interdits.</li>
          <li>Vous devez avoir <b>18 ans révolus</b> et résider dans une juridiction où le jeu est autorisé.</li>
        </ul>
      </div>

      <div className={s.section}>
        <h2>Argent réel &amp; équité prouvable</h2>
        <p>
          Les mises et les gains sont en argent réel (FCFA). Chaque tour est <b>provablement équitable</b> :
          le résultat est déterminé par une graine (seed) et un hash que vous pouvez vérifier
          après coup. L&apos;avantage de la maison est <b>affiché de manière transparente</b> — aucun
          truquage, aucun résultat manipulé.
        </p>
        <p>
          Les mouvements d&apos;argent (dépôts, mises, encaissements, retraits) sont enregistrés et
          traçables. Toute tentative de fraude entraîne la suspension du compte et le gel des fonds
          concernés.
        </p>
      </div>

      <div className={s.section}>
        <h2>Évolution du service</h2>
        <p>
          Nous pouvons <b>mettre à jour les fonctionnalités et les politiques</b> avec préavis. Les
          changements importants vous seront communiqués via l&apos;application ou par e-mail. La
          poursuite de l&apos;utilisation après notification vaut acceptation.
        </p>
      </div>

      <div className={s.section}>
        <h2>Responsabilité</h2>
        <p>
          Le jeu comporte un risque de perte financière. Vous êtes seul responsable de vos décisions
          de jeu et ne devez miser que ce que vous pouvez vous permettre de perdre. Consultez notre
          section{' '}
          <Link href="/legal#responsible" className="pp-gold-text">
            Jeu responsable
          </Link>
          .
        </p>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Privacy */
function Privacy() {
  return (
    <div>
      <p className={`pp-mono pp-dim ${s.updated}`}>
        POLITIQUE DE CONFIDENTIALITÉ · MIS À JOUR LE {LAST_UPDATED.toUpperCase()}
      </p>

      <div className={s.section}>
        <p>
          Nous prenons votre vie privée au sérieux. Cette politique explique quelles données nous
          collectons, pourquoi, et comment nous les protégeons. PillarPayout est une application
          réelle avec de vrais utilisateurs, et nous plaçons la confidentialité de vos données
          au-dessus de tout.
        </p>
      </div>

      <div className={s.section}>
        <h2>Informations que nous collectons</h2>
        <ul className={s.list}>
          <li>Détails du compte (nom d&apos;utilisateur, e-mail)</li>
          <li>Données transactionnelles (mises, recharges, encaissements)</li>
          <li>Données techniques de sécurité (adresse IP, appareil, journaux)</li>
        </ul>
      </div>

      <div className={s.section}>
        <h2>Comment nous utilisons ces informations</h2>
        <ul className={s.list}>
          <li>Fournir et améliorer l&apos;expérience de jeu</li>
          <li>Prévenir la fraude et garantir l&apos;intégrité de la plateforme</li>
          <li>Communiquer les messages essentiels du service (vérification, alertes de sécurité)</li>
        </ul>
      </div>

      <div className={s.section}>
        <h2>Protection des données</h2>
        <p>
          Nous utilisons le chiffrement en transit (HTTPS) et au repos pour les données sensibles.
          L&apos;accès aux données de production est strictement contrôlé. Les mots de passe et secrets
          ne sont <b>jamais stockés en clair</b>. Nous appliquons le principe du moindre privilège et
          auditons les accès.
        </p>
      </div>

      <div className={s.section}>
        <h2>Vos droits</h2>
        <ul className={s.list}>
          <li>Accéder à vos informations de compte, les mettre à jour ou les supprimer</li>
          <li>Exporter vos données sur demande</li>
          <li>Retirer votre consentement aux communications marketing à tout moment</li>
        </ul>
      </div>

      <div className={s.section}>
        <h2>Conservation</h2>
        <p>
          Nous conservons les données uniquement le temps nécessaire pour des raisons légales,
          comptables ou de sécurité, puis nous les supprimons de manière sécurisée.
        </p>
      </div>

      <div className={s.section}>
        <h2>Contact</h2>
        <p>
          Des questions sur la confidentialité ? Contactez le support via la page dédiée ou par
          e-mail à <a className="pp-gold-text" href="mailto:support@pillarpayout.cm">support@pillarpayout.cm</a>.
        </p>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- Responsible */
function Responsible() {
  return (
    <div>
      <p className={`pp-mono pp-dim ${s.updated}`}>JEU RESPONSABLE</p>

      <div className={s.section}>
        <div className={s.callout}>
          <div className={s.calloutIcon}>18+</div>
          <div className={s.calloutBody}>
            <h3>Réservé aux personnes majeures</h3>
            <p>
              PillarPayout est strictement interdit aux mineurs. L&apos;inscription exige d&apos;avoir
              <b> 18 ans révolus</b>. Une vérification d&apos;identité (KYC) est requise avant tout
              retrait d&apos;argent réel ; tout compte appartenant à une personne mineure est fermé,
              avec restitution encadrée des dépôts.
            </p>
          </div>
        </div>
      </div>

      <div className={s.section}>
        <h2>Limites de dépôt</h2>
        <p>
          Fixez vos propres plafonds pour garder le contrôle. Vous pouvez définir une limite
          <b> journalière, hebdomadaire ou mensuelle</b> depuis les paramètres de votre portefeuille.
          Toute baisse de limite s&apos;applique immédiatement ; toute hausse n&apos;est effective
          qu&apos;après un délai de réflexion de 24 heures.
        </p>
        <div className={s.tiles}>
          <div className={s.tile}>
            <div className={s.tileLabel}>Journalière</div>
            <div className={`pp-mono ${s.tileValue}`}>Modifiable</div>
            <div className={s.tileSub}>Baisse immédiate</div>
          </div>
          <div className={s.tile}>
            <div className={s.tileLabel}>Hebdomadaire</div>
            <div className={`pp-mono ${s.tileValue}`}>Modifiable</div>
            <div className={s.tileSub}>Hausse après 24 h</div>
          </div>
          <div className={s.tile}>
            <div className={s.tileLabel}>Mensuelle</div>
            <div className={`pp-mono ${s.tileValue}`}>Modifiable</div>
            <div className={s.tileSub}>Contrôle total</div>
          </div>
        </div>
        <div className={`pp-row ${s.actions}`}>
          <Link href="/wallet" className="pp-btn pp-btn--gold pp-btn--sm">
            Gérer mes limites de dépôt
          </Link>
        </div>
      </div>

      <div className={s.section}>
        <h2>Auto-exclusion</h2>
        <p>
          Besoin d&apos;une pause ? L&apos;auto-exclusion bloque l&apos;accès à votre compte et suspend toute
          possibilité de mise pour la durée choisie :
        </p>
        <ul className={s.list}>
          <li><b>Pause temporaire</b> — 24 heures, 7 jours ou 30 jours (période de « refroidissement »).</li>
          <li><b>Auto-exclusion prolongée</b> — 6 mois, 1 an, ou permanente.</li>
          <li>
            Pendant l&apos;exclusion : aucune mise, aucun dépôt, et retrait du marketing. L&apos;exclusion
            est <b>irréversible avant son terme</b> et couvre l&apos;ensemble de votre compte.
          </li>
        </ul>
        <p>
          Pour activer une auto-exclusion, contactez le support in-app ou écrivez à{' '}
          <a className="pp-gold-text" href="mailto:support@pillarpayout.cm">support@pillarpayout.cm</a>.
        </p>
      </div>

      <div className={s.section}>
        <h2>Reconnaître un problème de jeu</h2>
        <p>Le jeu doit rester un loisir. Soyez vigilant si vous :</p>
        <ul className={s.list}>
          <li>misez plus que ce que vous pouvez vous permettre de perdre ;</li>
          <li>tentez de « vous refaire » après une perte ;</li>
          <li>empruntez de l&apos;argent ou négligez vos obligations pour jouer ;</li>
          <li>jouez pour échapper au stress ou à l&apos;anxiété.</li>
        </ul>
        <p>
          Si vous vous reconnaissez, fixez une limite, activez une pause, et parlez-en. Le jeu
          n&apos;est jamais une source de revenus — c&apos;est un divertissement au risque maîtrisé.
        </p>
      </div>

      <div className={s.section}>
        <h2>Outils &amp; aide</h2>
        <ul className={s.list}>
          <li><b>Rappels de session</b> — recevez une alerte sur le temps de jeu écoulé.</li>
          <li><b>Historique transparent</b> — consultez toutes vos mises et encaissements à tout moment.</li>
          <li><b>Support dédié</b> — notre équipe peut vous accompagner vers une aide spécialisée.</li>
        </ul>
      </div>
    </div>
  );
}
