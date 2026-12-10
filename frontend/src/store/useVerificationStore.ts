/**
 * The last circuit verification result, kept so a panel can show it.
 *
 * `verifyCircuitFromStore` already produces discrete findings on every Run
 * (short circuit, LED overcurrent, reverse polarity, …) and they were consumed
 * by the confirm modal and then dropped. This is where they land instead, so
 * the Faults panel can list them after the modal is gone and after a run the
 * user confirmed.
 */
import { create } from 'zustand';
import type { VerificationResult } from '../simulation/verify/circuitVerifier';

interface VerificationState {
  result: VerificationResult | null;
  /** When the findings were produced, so the panel can say how old they are. */
  checkedAt: number | null;
  /**
   * Fingerprint of the circuit at the moment of the run. The panel compares it
   * with the circuit now, so findings from a circuit that has since been
   * edited are shown as out of date instead of as the current state.
   */
  signature: string | null;
  setResult: (result: VerificationResult | null, signature?: string | null) => void;
}

export const useVerificationStore = create<VerificationState>((set) => ({
  result: null,
  checkedAt: null,
  signature: null,
  setResult: (result, signature = null) =>
    set({ result, checkedAt: result ? Date.now() : null, signature: result ? signature : null }),
}));
