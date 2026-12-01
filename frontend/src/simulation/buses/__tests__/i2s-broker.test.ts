import { describe, expect, it, vi } from 'vitest';
import { I2sBroker } from '../i2sBroker';
import {
  b64ToBytes,
  bytesToB64,
  packInterleaved,
  unpackInterleaved,
  type I2sFrame,
} from '../i2sFrame';

function frame(n = 4, bits: 16 | 24 | 32 = 16): I2sFrame {
  const left = new Int32Array(n);
  const right = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = 1000 + i;
    right[i] = -1000 - i;
  }
  return { sampleRate: 16000, bits, channels: 2, left, right };
}

function txEvent(over: Partial<Parameters<I2sBroker['ingestTx']>[1]> = {}) {
  return {
    port: 0,
    rate: 16000,
    bits: 16 as const,
    channels: 2 as const,
    bclk: 5,
    ws: 6,
    data: 7,
    pcm: bytesToB64(packInterleaved(frame())),
    ...over,
  };
}

describe('I2sBroker TX (guest -> sink)', () => {
  it('delivers a block to a sink wired to the same BCLK/WS pads', () => {
    const b = new I2sBroker();
    const onFrame = vi.fn();
    b.attach({ owner: 'amp', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 } }, { onFrame });

    expect(b.ingestTx('board-1', txEvent())).toBe(1);
    expect(onFrame).toHaveBeenCalledTimes(1);
    const [got, slot] = onFrame.mock.calls[0];
    expect(slot).toBe('both');
    expect(got.sampleRate).toBe(16000);
    expect(got.bits).toBe(16);
    expect(Array.from(got.left)).toEqual([1000, 1001, 1002, 1003]);
    expect(Array.from(got.right)).toEqual([-1000, -1001, -1002, -1003]);
  });

  it('reaches nobody when the part sits on other pads, even if it is the only part', () => {
    const b = new I2sBroker();
    const onFrame = vi.fn();
    b.attach({ owner: 'amp', role: 'sink', pins: { sck: 15, ws: 16, sd: 17 } }, { onFrame });

    expect(b.ingestTx('board-1', txEvent())).toBe(0);
    expect(onFrame).not.toHaveBeenCalled();
  });

  it('reaches nobody when the engine could not resolve the clock pads', () => {
    const b = new I2sBroker();
    const onFrame = vi.fn();
    b.attach({ owner: 'amp', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 } }, { onFrame });

    expect(b.ingestTx('board-1', txEvent({ bclk: null }))).toBe(0);
    expect(b.ingestTx('board-1', txEvent({ ws: null }))).toBe(0);
    expect(onFrame).not.toHaveBeenCalled();
  });

  it('skips a sink whose data pin is not the pad the guest drives', () => {
    const b = new I2sBroker();
    const onFrame = vi.fn();
    b.attach({ owner: 'amp', role: 'sink', pins: { sck: 5, ws: 6, sd: 9 } }, { onFrame });

    expect(b.ingestTx('board-1', txEvent())).toBe(0);
    expect(onFrame).not.toHaveBeenCalled();
  });

  it('ignores sources on the TX path', () => {
    const b = new I2sBroker();
    const onFrame = vi.fn();
    b.attach({ owner: 'mic', role: 'source', pins: { sck: 5, ws: 6, sd: 7 } }, { onFrame });

    expect(b.ingestTx('board-1', txEvent())).toBe(0);
    expect(onFrame).not.toHaveBeenCalled();
  });

  it('scopes an endpoint to its own board', () => {
    const b = new I2sBroker();
    const onFrame = vi.fn();
    b.attach(
      { owner: 'amp', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 }, boardId: 'board-1' },
      { onFrame },
    );

    expect(b.ingestTx('board-2', txEvent())).toBe(0);
    expect(b.ingestTx('board-1', txEvent())).toBe(1);
    expect(onFrame).toHaveBeenCalledTimes(1);
  });

  it('re-attaching the same part replaces it instead of double delivering', () => {
    const b = new I2sBroker();
    const first = vi.fn();
    const second = vi.fn();
    b.attach({ owner: 'amp', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 } }, { onFrame: first });
    b.attach({ owner: 'amp', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 } }, { onFrame: second });

    expect(b.ingestTx('board-1', txEvent())).toBe(1);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('stops delivering once the handle is disposed', () => {
    const b = new I2sBroker();
    const onFrame = vi.fn();
    const handle = b.attach(
      { owner: 'amp', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 } },
      { onFrame },
    );
    handle.dispose();

    expect(b.ingestTx('board-1', txEvent())).toBe(0);
    expect(onFrame).not.toHaveBeenCalled();
  });

  it('keeps one throwing sink from starving the others', () => {
    const b = new I2sBroker();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const good = vi.fn();
    b.attach({ owner: 'bad', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 } }, {
      onFrame: () => {
        throw new Error('boom');
      },
    });
    b.attach({ owner: 'good', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 } }, { onFrame: good });

    expect(b.ingestTx('board-1', txEvent())).toBe(1);
    expect(good).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('I2sBroker RX (source -> guest)', () => {
  const rxReq = (over: Partial<Parameters<I2sBroker['serveRx']>[1]> = {}) => ({
    port: 0,
    rate: 16000,
    bits: 16 as const,
    channels: 2 as const,
    bclk: 15,
    ws: 16,
    frames: 4,
    ...over,
  });

  it('pulls from the wired source and hands the packed block to the board transport', () => {
    const b = new I2sBroker();
    const supplied = frame();
    const pull = vi.fn().mockReturnValue(supplied);
    const sendRx = vi.fn();
    b.attach({ owner: 'mic', role: 'source', pins: { sck: 15, ws: 16, sd: 17 } }, { pull });
    b.bindBoard('board-1', sendRx);

    const got = b.serveRx('board-1', rxReq());

    expect(got).toBe(supplied);
    expect(pull).toHaveBeenCalledWith(4, 16000, 16);
    expect(sendRx).toHaveBeenCalledTimes(1);
    const [port, rate, bits, channels, pcmB64] = sendRx.mock.calls[0];
    expect([port, rate, bits, channels]).toEqual([0, 16000, 16, 2]);
    const back = unpackInterleaved(b64ToBytes(pcmB64), rate, bits, channels);
    expect(Array.from(back.left)).toEqual(Array.from(supplied.left));
    expect(Array.from(back.right)).toEqual(Array.from(supplied.right));
  });

  it('returns null and sends nothing when no source sits on those clocks', () => {
    const b = new I2sBroker();
    const pull = vi.fn().mockReturnValue(frame());
    const sendRx = vi.fn();
    b.attach({ owner: 'mic', role: 'source', pins: { sck: 5, ws: 6, sd: 7 } }, { pull });
    b.bindBoard('board-1', sendRx);

    expect(b.serveRx('board-1', rxReq())).toBeNull();
    expect(pull).not.toHaveBeenCalled();
    expect(sendRx).not.toHaveBeenCalled();
  });

  it('returns null when the source has nothing to play', () => {
    const b = new I2sBroker();
    const sendRx = vi.fn();
    b.attach({ owner: 'mic', role: 'source', pins: { sck: 15, ws: 16, sd: 17 } }, {
      pull: () => null,
    });
    b.bindBoard('board-1', sendRx);

    expect(b.serveRx('board-1', rxReq())).toBeNull();
    expect(sendRx).not.toHaveBeenCalled();
  });

  it('does not throw when the board has no transport bound', () => {
    const b = new I2sBroker();
    b.attach({ owner: 'mic', role: 'source', pins: { sck: 15, ws: 16, sd: 17 } }, {
      pull: () => frame(),
    });

    expect(() => b.serveRx('board-1', rxReq())).not.toThrow();
  });

  it('unbinding a transport stops RX delivery', () => {
    const b = new I2sBroker();
    const sendRx = vi.fn();
    b.attach({ owner: 'mic', role: 'source', pins: { sck: 15, ws: 16, sd: 17 } }, {
      pull: () => frame(),
    });
    const unbind = b.bindBoard('board-1', sendRx);
    unbind();

    b.serveRx('board-1', rxReq());
    expect(sendRx).not.toHaveBeenCalled();
  });
});

describe('I2sBroker isolation between boards', () => {
  it('keeps one board’s parts and transport apart from another board’s', () => {
    const b = new I2sBroker();
    const ampA = vi.fn();
    const sendA = vi.fn();
    const sendB = vi.fn();
    b.attach(
      { owner: 'amp-a', role: 'sink', pins: { sck: 5, ws: 6, sd: 7 }, boardId: 'a' },
      { onFrame: ampA },
    );
    b.attach({ owner: 'mic-a', role: 'source', pins: { sck: 15, ws: 16, sd: 17 }, boardId: 'a' }, {
      pull: () => frame(),
    });
    b.bindBoard('a', sendA);
    b.bindBoard('b', sendB);

    expect(b.ingestTx('a', txEvent())).toBe(1);
    expect(b.ingestTx('b', txEvent())).toBe(0);
    b.serveRx('a', { port: 0, rate: 16000, bits: 16, channels: 2, bclk: 15, ws: 16, frames: 4 });
    expect(sendA).toHaveBeenCalledTimes(1);
    expect(sendB).not.toHaveBeenCalled();
    expect(ampA).toHaveBeenCalledTimes(1);
  });
});
