/**
 * i2sSynthetic.ts: where the audio parts meet the I2S bus broker.
 *
 * The frame ABI and the broker are the I2S agent's (simulation/buses/i2sFrame.ts
 * and i2sBroker.ts, branch feat/i2s). This file re-exports them for the parts
 * and adds the two test helpers that stand in for the engine: `feed` hands a
 * sink the block a guest transmitted, `pull` asks a source for a block the
 * guest wants to receive, both through the broker's own matching rules (the
 * clocks must be on the pads the part is wired to).
 */
import { i2sBroker, attachI2sEndpoint } from '../buses/i2sBroker';
import {
  packInterleaved,
  bytesToB64,
  type I2sBits,
  type I2sFrame,
} from '../buses/i2sFrame';

export { attachI2sEndpoint, i2sBroker };
export type { I2sFrame, I2sBits };

/** Engine stand-in: guest transmits `frame` on these pads. Returns sinks reached. */
export function feedSink(
  frame: I2sFrame,
  pads: { bclk: number; ws: number; data?: number },
  boardId = 'test',
): number {
  return i2sBroker.ingestTx(boardId, {
    port: 0,
    rate: frame.sampleRate,
    bits: frame.bits,
    channels: frame.channels,
    bclk: pads.bclk,
    ws: pads.ws,
    data: pads.data ?? null,
    pcm: bytesToB64(packInterleaved(frame)),
  });
}

/** Engine stand-in: guest RX is short of `frames` on these pads. */
export function pullSource(
  frames: number,
  rate: number,
  bits: I2sBits,
  pads: { bclk: number; ws: number },
  boardId = 'test',
): I2sFrame | null {
  return i2sBroker.serveRx(boardId, {
    port: 0,
    rate,
    bits,
    channels: 2,
    bclk: pads.bclk,
    ws: pads.ws,
    frames,
  });
}

export function resetI2sSyntheticForTest(): void {
  i2sBroker.clear();
}
