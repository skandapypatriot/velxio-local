/**
 * Unlock overlay: registers gated parts/boards, removes paywall gates and ads.
 * Mounted only when the bundle is built with VITE_LOCAL_BUILD=true.
 */
import registry from '../services/ComponentRegistry';
import { buildLocalCatalog, ensureLocalElementsDefined, LOCAL_BOARDS } from '../lib/localCatalog';
import { registerProBoards } from '../lib/proBoardRegistry';
import { installBoardGateImpl } from '../lib/proBoardGate';
import { installSdCardUploadGate } from '../lib/proSdCardGate';
import { suppressOnlineOnlyAds, ONLINE_ONLY_BOARD_ADS, ONLINE_ONLY_COMPONENT_ADS } from '../lib/onlineOnlyBoards';
import '../simulation/gated';

const g = globalThis as unknown as { __velxioLocalUnlocked?: boolean };

export function mountLocalOverlay(): void {
  if (g.__velxioLocalUnlocked) return;
  g.__velxioLocalUnlocked = true;

  try {
    ensureLocalElementsDefined();
    registerProBoards(LOCAL_BOARDS);
    suppressOnlineOnlyAds([
      ...ONLINE_ONLY_BOARD_ADS.map((a) => a.id),
      ...ONLINE_ONLY_COMPONENT_ADS.map((a) => a.id),
    ]);
    installBoardGateImpl(() => 'allow');
    installSdCardUploadGate(() => true);
    (window as unknown as { __velxio_pro_gate__?: (c: unknown) => boolean }).__velxio_pro_gate__ = () => false;

    const merge = () => registry.mergeComponents(buildLocalCatalog());
    if (registry.isLoaded) merge();
    registry.loadPromise.then(merge).catch((err) => console.warn('[local] catalogue merge failed:', err));
  } catch (err) {
    console.warn('[local] overlay mount failed:', err);
  }
}
