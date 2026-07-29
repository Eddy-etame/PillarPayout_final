'use client';
// ============================================================================
// Admin · LA CAISSE — withdrawal operations + identity decisions.
// ----------------------------------------------------------------------------
// The screen the business is actually run from on day one. Three things, in the
// order an operator needs them at 8am:
//
//   1. LES GARDE-FOUS — can I pay today at all? Float, what has already left
//      today against the daily cap, and the one sentence that matters: does the
//      float still cover what is queued? A red banner here means STOP, not
//      "interesting metric".
//   2. LA FILE — every withdrawal whose money has left a player's balance but
//      not yet the house. Confirm it, refuse it (which REFUNDS the player), or
//      relance the operator. Each row carries the player's identity state, so
//      an operator never approves a payout to an unverified account by accident.
//   3. LES IDENTITÉS — the KYC files waiting for a verdict. Verify or refuse,
//      with a reason the player will read.
//
// Every number here is admin-only and behind the admin gate. The exposure rule
// bans amounts from PUBLIC surfaces; this is the surface they exist for.
//
// Nothing on this screen computes money. Every action posts an id + a reason to
// /api/admin/payouts, which moves francs only through settle.js.
// ============================================================================
import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatFCFA, formatNumber } from '@/lib/format';
import { Panel, Button, Badge, Input, Modal, Spinner, useToast } from '@/components/ui';
import { KYC_LABELS } from '@/lib/kyc';
import s from './admin.module.css';

const STATUS_META = {
  pending: { label: 'En attente', tone: 'gold' },
  processing: { label: 'En traitement', tone: 'gold' },
  success: { label: 'Payé', tone: 'mint' },
  failed: { label: 'Échoué', tone: 'crash' },
  cancelled: { label: 'Annulé', tone: 'default' },
};

const ID_TYPE_LABEL = { cni: 'CNI', passport: 'Passeport', permis: 'Permis' };

function when(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('fr-FR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

// "il y a 3h12" — an operator judges a queue by age, not by timestamp.
function age(minutes) {
  if (minutes == null) return '—';
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  if (h < 24) return `${h} h ${String(minutes % 60).padStart(2, '0')}`;
  return `${Math.floor(h / 24)} j`;
}

function dobFR(d) {
  if (!d) return '—';
  try {
    return new Date(`${d}T00:00:00Z`).toLocaleDateString('fr-FR', {
      day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC',
    });
  } catch {
    return '—';
  }
}

function KycPill({ status }) {
  const meta = KYC_LABELS[status] || KYC_LABELS.unverified;
  return <Badge tone={meta.tone} dot={status !== 'unverified'}>{meta.label}</Badge>;
}

export default function AdminPayouts({ token }) {
  const toast = useToast();

  const [data, setData] = useState(null);
  const [state, setState] = useState('loading'); // loading | ok | error
  const [busy, setBusy] = useState(false);
  const [rejectTx, setRejectTx] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [kycReject, setKycReject] = useState(null);
  const [kycReason, setKycReason] = useState('');

  const load = useCallback(
    async (alive = true) => {
      if (!token) return;
      try {
        const res = await fetch('/api/admin/payouts', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.ok === false) throw new Error(json.error || 'Échec');
        if (alive) {
          setData(json);
          setState('ok');
        }
      } catch {
        if (alive) setState((p) => (p === 'ok' ? 'ok' : 'error'));
      }
    },
    [token]
  );

  useEffect(() => {
    let alive = true;
    load(alive);
    // A payout queue is a live thing — an operator leaves this tab open.
    const id = setInterval(() => load(alive), 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [load]);

  const act = useCallback(
    async (payload, fallbackMsg) => {
      setBusy(true);
      try {
        const res = await fetch('/api/admin/payouts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => ({}));
        if (json.ok) {
          toast.success(json.message || fallbackMsg || 'Action effectuée.');
          await load(true);
          return true;
        }
        toast.error(json.error || "L'action a échoué.");
        return false;
      } catch {
        toast.error('Erreur réseau.');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [token, toast, load]
  );

  const guard = data?.guard || null;
  const pending = data?.queue?.pending || [];
  const failed = data?.queue?.failed || [];
  const paid = data?.queue?.paid || [];
  const kycQueue = data?.kycQueue || [];

  // The alarms, most severe first. An operator reads the top one and stops.
  const alerts = useMemo(() => {
    if (!guard) return [];
    const out = [];
    if (guard.floatUnknown) {
      out.push({
        tone: 'warn',
        text: 'Float inconnu — bonus_settings.house_float n’a pas pu être lu. Les garde-fous ne peuvent pas être calculés.',
      });
    }
    if (guard.floatShort) {
      out.push({
        tone: 'stop',
        text: `Le float ne couvre pas la file : il manque ${formatFCFA(guard.floatShortfall)} pour payer les ${guard.pendingCount} retrait(s) en attente. Réapprovisionnez avant de confirmer.`,
      });
    }
    if (guard.dailyCapBreached) {
      out.push({
        tone: 'stop',
        text: `Plafond journalier atteint : ${formatFCFA(guard.paidToday)} déjà payés sur ${formatFCFA(guard.dailyCap)}. Toute confirmation supplémentaire dépasse la limite que vous vous êtes fixée.`,
      });
    } else if (guard.dailyCapWarn) {
      out.push({
        tone: 'warn',
        text: `Plafond journalier bientôt atteint : ${formatFCFA(guard.paidToday)} sur ${formatFCFA(guard.dailyCap)} (${guard.dailyUsedPct}%).`,
      });
    }
    if (guard.largeCount > 0) {
      out.push({
        tone: 'warn',
        text: `${guard.largeCount} retrait(s) en attente dépassent ${formatFCFA(guard.largeThreshold)} — vérifiez l’identité et l’origine des fonds avant de confirmer.`,
      });
    }
    if (data && data.kycEnforced === false) {
      out.push({
        tone: 'info',
        text: 'KYC_REQUIRED=0 — la vérification d’identité n’est PAS exigée avant un retrait. À passer à 1 avant l’argent réel.',
      });
    }
    if (data && data.kycReady === false) {
      out.push({
        tone: 'warn',
        text: 'Table kyc_submissions absente — appliquez la migration 0012_kyc.sql pour recevoir les dossiers d’identité.',
      });
    }
    return out;
  }, [guard, data]);

  if (state === 'loading' && !data) {
    return (
      <Panel>
        <div className="pp-center pp-stack pp-gap-3" style={{ padding: 'var(--pp-s7)' }}>
          <Spinner size="lg" />
          <span className="pp-muted">Ouverture de la caisse…</span>
        </div>
      </Panel>
    );
  }
  if (state === 'error' && !data) {
    return (
      <Panel>
        <div className={s.empty} style={{ padding: 'var(--pp-s6)' }}>
          La file de paiement n’a pas pu être chargée.
          <div style={{ marginTop: 'var(--pp-s4)' }}>
            <Button variant="gold" onClick={() => load(true)}>Réessayer</Button>
          </div>
        </div>
      </Panel>
    );
  }

  return (
    <div className="pp-stack pp-gap-6">
      {/* ================= 1 · GARDE-FOUS ================= */}
      <div>
        <span className={s.eyebrow}><i />Trésorerie · Garde-fous</span>
        <h2 className={s.h2} style={{ marginBottom: 'var(--pp-s4)' }}>Puis-je payer aujourd’hui ?</h2>

        {alerts.length > 0 && (
          <div className={s.alertStack}>
            {alerts.map((a, i) => (
              <p key={i} className={`${s.alert} ${a.tone === 'stop' ? s.alertStop : a.tone === 'warn' ? s.alertWarn : s.alertInfo}`}>
                {a.text}
              </p>
            ))}
          </div>
        )}

        <div className={`${s.kpiBand} ${s.kpiBand4}`}>
          <div className={s.kpiCell}>
            <span className={s.kpiLabel}>Float maison</span>
            <span className={`${s.kpiValue} ${s.kpiGold}`}>{guard?.houseFloat != null ? formatFCFA(guard.houseFloat) : '—'}</span>
            <span className={s.kpiSub}>{guard?.floatUnknown ? 'bonus_settings non lu' : 'Compte de règlement'}</span>
          </div>
          <div className={s.kpiCell}>
            <span className={s.kpiLabel}>Payé aujourd’hui</span>
            <span className={`${s.kpiValue} ${guard?.dailyCapBreached ? s.kpiCrash : ''}`}>{formatFCFA(guard?.paidToday || 0)}</span>
            <span className={s.kpiSub}>
              {guard?.paidTodayCount || 0} retrait(s)
              {guard?.dailyCap != null ? ` · plafond ${formatFCFA(guard.dailyCap)}` : ''}
            </span>
          </div>
          <div className={s.kpiCell}>
            <span className={s.kpiLabel}>File en attente</span>
            <span className={`${s.kpiValue} ${guard?.floatShort ? s.kpiCrash : s.kpiMint}`}>{formatFCFA(guard?.pendingTotal || 0)}</span>
            <span className={s.kpiSub}>{formatNumber(guard?.pendingCount || 0)} demande(s) à traiter</span>
          </div>
          <div className={s.kpiCell}>
            <span className={s.kpiLabel}>Reste payable aujourd’hui</span>
            <span className={s.kpiValue}>{guard?.dailyRemaining != null ? formatFCFA(guard.dailyRemaining) : '—'}</span>
            <span className={s.kpiSub}>
              {guard?.dailyCapRate != null ? `${Math.round(guard.dailyCapRate * 100)}% du float / jour` : '—'}
            </span>
          </div>
        </div>
      </div>

      {/* ================= 2 · LA FILE ================= */}
      <div>
        <span className={s.eyebrow}><i />Opérations</span>
        <h2 className={s.h2} style={{ marginBottom: 'var(--pp-s4)' }}>
          File de retraits <small>{formatNumber(pending.length)} en cours</small>
        </h2>
        <Panel pad={false}>
          {pending.length === 0 ? (
            <div className={s.empty}>
              Aucun retrait en attente. Quand un joueur demande son argent, il apparaît ici.
            </div>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Réf.</th><th>Joueur</th><th>Identité</th><th>Montant</th>
                    <th>Vers</th><th>Attente</th><th>Statut</th><th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pending.map((r) => (
                    <tr key={r.id} className={r.large ? s.rowFlag : ''}>
                      <td className={s.num}>#{r.id}</td>
                      <td>
                        <span className={s.playerCell}>
                          {r.player.username}
                          {r.player.blocked && <Badge tone="crash">Bloqué</Badge>}
                        </span>
                      </td>
                      <td><KycPill status={r.player.kycStatus} /></td>
                      <td className={`${s.num} ${s.gold}`}>
                        {formatFCFA(r.amount)}
                        {r.large && <span className={s.flagTag} title={`Au-dessus de ${formatFCFA(guard?.largeThreshold || 0)}`}>gros montant</span>}
                      </td>
                      <td className="pp-muted">
                        {r.method}
                        {r.phone ? <><br /><span className="pp-mono" style={{ fontSize: 12 }}>{r.phone}</span></> : null}
                      </td>
                      <td className="pp-muted">{age(r.ageMinutes)}</td>
                      <td>
                        <Badge tone={STATUS_META[r.status]?.tone || 'default'} dot>
                          {STATUS_META[r.status]?.label || r.status}
                        </Badge>
                        {r.ops?.action && (
                          <div className={s.opsNote}>
                            {r.ops.action} · {when(r.ops.at)}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="pp-row pp-gap-2" style={{ flexWrap: 'wrap' }}>
                          <Button
                            size="sm"
                            variant="mint"
                            disabled={busy || r.status !== 'processing'}
                            onClick={() => act({ action: 'approve_payout', txId: r.id }, 'Retrait confirmé.')}
                          >
                            Confirmer
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy || r.status !== 'processing'}
                            onClick={() => act({ action: 'retry_payout', txId: r.id }, 'Relance envoyée.')}
                          >
                            Relancer
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={busy || r.status !== 'processing'}
                            onClick={() => { setRejectTx(r); setRejectReason(''); }}
                          >
                            Refuser
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <p className={s.footnote}>
          « Confirmer » clôt la ligne comme payée et émet le reçu du joueur — le solde a déjà été débité au
          moment de la demande. « Refuser » <b>recrédite</b> le joueur. Chaque décision est journalisée avec
          votre identifiant.
        </p>
      </div>

      {/* ================= 3 · IDENTITÉS ================= */}
      <div>
        <span className={s.eyebrow}><i />Conformité</span>
        <h2 className={s.h2} style={{ marginBottom: 'var(--pp-s4)' }}>
          Vérifications d’identité <small>{formatNumber(kycQueue.length)} en attente</small>
        </h2>
        <Panel pad={false}>
          {data?.kycReady === false ? (
            <div className={s.empty}>
              Migration 0012_kyc.sql non appliquée — aucun dossier ne peut être reçu.
            </div>
          ) : kycQueue.length === 0 ? (
            <div className={s.empty}>Aucun dossier en attente d’examen.</div>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr><th>Joueur</th><th>Nom déclaré</th><th>Naissance</th><th>Pièce</th><th>Ville</th><th>Reçu</th><th>Décision</th></tr>
                </thead>
                <tbody>
                  {kycQueue.map((k) => (
                    <tr key={k.id}>
                      <td><span className={s.playerCell}>{k.username}</span></td>
                      <td>{k.fullName || '—'}</td>
                      <td className="pp-muted">{dobFR(k.dateOfBirth)}</td>
                      <td className="pp-mono" style={{ fontSize: 12 }}>
                        {ID_TYPE_LABEL[k.idType] || k.idType || '—'}
                        <br />
                        {k.idNumberMasked || '—'}
                      </td>
                      <td className="pp-muted">{k.city || '—'}</td>
                      <td className="pp-muted">{when(k.createdAt)}</td>
                      <td>
                        <div className="pp-row pp-gap-2" style={{ flexWrap: 'wrap' }}>
                          <Button
                            size="sm"
                            variant="mint"
                            disabled={busy}
                            onClick={() => act({ action: 'kyc_verify', userId: k.userId }, 'Identité vérifiée.')}
                          >
                            Vérifier
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={busy}
                            onClick={() => { setKycReject(k); setKycReason(''); }}
                          >
                            Refuser
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <p className={s.footnote}>
          Le numéro de pièce est masqué : seuls les quatre derniers caractères s’affichent, assez pour
          confronter la carte présentée sans jamais afficher, journaliser ni capturer une pièce d’identité
          complète. Aucun document n’est stocké.
        </p>
      </div>

      {/* ================= 4 · HISTORIQUE ================= */}
      <div>
        <span className={s.eyebrow}><i />Journal</span>
        <h2 className={s.h2} style={{ marginBottom: 'var(--pp-s4)' }}>Échecs (7 j) & paiements (24 h)</h2>
        <Panel pad={false}>
          {failed.length === 0 && paid.length === 0 ? (
            <div className={s.empty}>Aucun mouvement récent.</div>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr><th>Réf.</th><th>Joueur</th><th>Montant</th><th>Vers</th><th>Statut</th><th>Quand</th><th>Motif / opérateur</th></tr>
                </thead>
                <tbody>
                  {[...failed, ...paid].map((r) => (
                    <tr key={`${r.status}-${r.id}`}>
                      <td className={s.num}>#{r.id}</td>
                      <td><span className={s.playerCell}>{r.player.username}</span></td>
                      <td className={`${s.num} ${r.status === 'success' ? s.mint : ''}`}>{formatFCFA(r.amount)}</td>
                      <td className="pp-muted">{r.method}</td>
                      <td>
                        <Badge tone={STATUS_META[r.status]?.tone || 'default'} dot>
                          {STATUS_META[r.status]?.label || r.status}
                        </Badge>
                      </td>
                      <td className="pp-muted">{when(r.updatedAt || r.createdAt)}</td>
                      <td className="pp-muted" style={{ maxWidth: 260 }}>
                        {r.ops?.note || r.failureReason || r.providerMessage || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      {/* ---- Refuser un retrait ---- */}
      <Modal
        open={!!rejectTx}
        onClose={() => setRejectTx(null)}
        title={rejectTx ? `Refuser le retrait #${rejectTx.id}` : 'Refuser'}
        footer={
          <div className="pp-row pp-gap-2" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setRejectTx(null)}>Annuler</Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={rejectReason.trim().length < 3}
              onClick={async () => {
                const ok = await act(
                  { action: 'reject_payout', txId: rejectTx.id, reason: rejectReason.trim() },
                  'Retrait refusé.'
                );
                if (ok) setRejectTx(null);
              }}
            >
              Refuser et recréditer
            </Button>
          </div>
        }
      >
        <div className="pp-stack pp-gap-3">
          <p className="pp-muted" style={{ fontSize: 14 }}>
            {rejectTx
              ? `${formatFCFA(rejectTx.amount)} seront RECRÉDITÉS sur le solde de ${rejectTx.player.username}. Le joueur pourra redemander son retrait.`
              : ''}
          </p>
          <Input
            label="Motif du refus"
            placeholder="Ex. numéro Mobile Money non conforme"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            hint="Minimum 3 caractères — journalisé dans admin_logs avec votre identifiant."
          />
        </div>
      </Modal>

      {/* ---- Refuser une identité ---- */}
      <Modal
        open={!!kycReject}
        onClose={() => setKycReject(null)}
        title={kycReject ? `Refuser la vérification de ${kycReject.username}` : 'Refuser'}
        footer={
          <div className="pp-row pp-gap-2" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setKycReject(null)}>Annuler</Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={kycReason.trim().length < 3}
              onClick={async () => {
                const ok = await act(
                  { action: 'kyc_reject', userId: kycReject.userId, reason: kycReason.trim() },
                  'Vérification refusée.'
                );
                if (ok) setKycReject(null);
              }}
            >
              Refuser la vérification
            </Button>
          </div>
        }
      >
        <Input
          label="Motif du refus"
          placeholder="Ex. le nom ne correspond pas à la pièce"
          value={kycReason}
          onChange={(e) => setKycReason(e.target.value)}
          hint="Le joueur lira ce motif et pourra corriger puis renvoyer son dossier."
        />
      </Modal>
    </div>
  );
}
