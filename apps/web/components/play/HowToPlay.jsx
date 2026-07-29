'use client';
// ============================================================================
// HowToPlay — the permanent "Comment jouer" affordance for /play.
//
// The first-run coach fires once and is gone. This is what remains: a tiny
// link in the bet console header (and in the in-game nav) that opens the rule
// again, whenever the player wants it.
//
// IT DOES NOT OWN ANY COPY. The Q&A is the SAME text the /support help centre
// publishes — FAQ_TEXT filtered to the 'play' category. Two versions of "how
// the game works" would drift, and one of them would end up wrong. The only
// sentence written here is the one-line rule at the top, which exists because
// the FAQ answers are paragraphs and a newcomer needs the rule in three
// seconds.
// ============================================================================
import Link from 'next/link';
import { Button, Modal } from '@/components/ui';
import { FAQ_TEXT } from '@/app/support/faq-text';
import styles from './HowToPlay.module.css';

const PLAY_FAQ = FAQ_TEXT.filter((f) => f.cat === 'play');

export default function HowToPlay({ open, onClose }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Comment jouer"
      footer={
        <Button variant="gold" block onClick={onClose}>
          J’ai compris
        </Button>
      }
    >
      <p className={styles.rule}>
        Une seule règle : <b>encaissez avant que la tour ne s’effondre.</b> À temps, vous
        gardez votre mise multipliée. Trop tard, la mise du tour est perdue.
      </p>

      <ol className={styles.list}>
        {PLAY_FAQ.map((f) => (
          <li key={f.q}>
            <b>{f.q}</b>
            <span>{f.a}</span>
          </li>
        ))}
      </ol>

      <Link href="/support" className={styles.more} onClick={onClose}>
        Toutes les questions · aide &amp; support →
      </Link>
    </Modal>
  );
}
