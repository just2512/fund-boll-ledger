import { useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ScannerPage, { type ScannerProgress } from '../../src/etf-screener/ScannerPage';
import type { EtfScanSnapshot } from '../../src/etf-screener/types';
import type { Fund } from '../../src/types';
import '../../src/styles.css';
import '../../src/native.css';

declare global {
  interface Window {
    __HARNESS_SNAPSHOT__?: EtfScanSnapshot;
    __HARNESS_TICKS__?: number;
    __HARNESS_DONE__?: boolean;
  }
}

function Harness() {
  const [funds] = useState<Fund[]>([]);
  const handleAddFunds = useCallback(() => undefined, []);
  const handleRefreshScan = useCallback(async (
    _signal: AbortSignal,
    onProgress: (progress: ScannerProgress) => void,
  ) => {
    const snapshot = window.__HARNESS_SNAPSHOT__;
    if (!snapshot) throw new Error('missing harness snapshot');
    window.__HARNESS_TICKS__ = 0;
    window.__HARNESS_DONE__ = false;
    let progressCallMs = 0;
    let waitMs = 0;
    for (let completed = 1; completed <= snapshot.rows.length; completed += 1) {
      const callStart = performance.now();
      onProgress({
        completed,
        total: snapshot.rows.length,
        failed: 0,
        cacheHits: completed,
        cacheMisses: 0,
        cacheErrors: 0,
      });
      progressCallMs += performance.now() - callStart;
      const waitStart = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 0));
      waitMs += performance.now() - waitStart;
    }
    (window as any).__HARNESS_TIMING__ = { progressCallMs, waitMs };
    window.__HARNESS_TICKS__ = snapshot.rows.length;
    (window as any).__HARNESS_PHASE__ = 'finish';
    window.__HARNESS_DONE__ = true;
    return { ...snapshot, generatedAt: new Date().toISOString() };
  }, []);

  return (
    <ScannerPage
      funds={funds}
      onAddFunds={handleAddFunds}
      onRefreshScan={handleRefreshScan}
    />
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
