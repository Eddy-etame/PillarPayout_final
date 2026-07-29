// /fairness — server shell.
//
// The screen itself is a client component (Web Crypto verifier + scroll motion),
// but the DISCLOSED max-round-exposure cap lives in the server environment
// (MAX_ROUND_EXPOSURE — the same var the round engine enforces; see
// lib/exposure.js). Reading it here and passing it down is what keeps the
// payout-proof section honest: the number on screen is the number the engine
// obeys, never a hardcoded one.
import FairnessScreen from './FairnessScreen';
import { MAX_ROUND_EXPOSURE } from '@/lib/exposure';

export default function FairnessPage() {
  return <FairnessScreen maxRoundExposure={MAX_ROUND_EXPOSURE} />;
}
