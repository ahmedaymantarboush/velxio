/**
 * Which QEMU libraries the backend found (GET /api/simulation/esp32/capabilities).
 * Used to show the Debug button as unavailable, instead of broken, on a RISC-V
 * board (ESP32-C3) when libqemu-riscv32 is not installed.
 */
import { useEffect, useState } from 'react';
import { apiBase } from '../simulation/Esp32Bridge';

export interface Esp32Capabilities {
  libqemu_xtensa?: string;
  libqemu_riscv32?: string;
}

let cached: Promise<Esp32Capabilities | null> | null = null;

/** One fetch per page load; null when the backend can't be asked. */
export function fetchEsp32Capabilities(): Promise<Esp32Capabilities | null> {
  if (!cached) {
    cached = fetch(`${apiBase()}/simulation/esp32/capabilities`)
      .then((r) => (r.ok ? (r.json() as Promise<Esp32Capabilities>) : null))
      .catch(() => null);
  }
  return cached;
}

/** For tests. */
export function resetEsp32CapabilitiesCache(): void {
  cached = null;
}

/**
 * Whether the Debug button is usable. Only a definite answer from the backend
 * that the RISC-V library is missing disables it: an unknown answer (still
 * loading, backend unreachable) leaves it enabled, so the panel's own error
 * is what the user sees instead of a button that is wrongly greyed out.
 */
export function debugAvailable(riscv: boolean, caps: Esp32Capabilities | null): boolean {
  if (!riscv || caps === null) return true;
  return !!caps.libqemu_riscv32;
}

export function useEsp32Capabilities(): Esp32Capabilities | null {
  const [caps, setCaps] = useState<Esp32Capabilities | null>(null);
  useEffect(() => {
    let live = true;
    void fetchEsp32Capabilities().then((c) => {
      if (live) setCaps(c);
    });
    return () => {
      live = false;
    };
  }, []);
  return caps;
}
