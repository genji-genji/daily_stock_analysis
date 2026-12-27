import { useEffect, useState } from 'react';
import { readSnapshot, type Snapshot } from '../utils/portfolioScenarios';

export type LocalSource = { loading: boolean; failed?: boolean; snapshot?: Snapshot };

export function useLocalHoldings() {
  const enabled = window.location.hostname === '127.0.0.1';
  const [state, setState] = useState<LocalSource>({loading: enabled});
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    let active = true;
    async function read() {
      try {
        const response = await fetch('/api/v1/portfolio/local-baseline', {
          mode: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
          headers: {'X-Desk-View': 'baseline'},
        });
        if (!response.ok) throw new Error();
        const snapshot = response.status === 204 ? undefined : readSnapshot(await response.text());
        if (active) setState({loading:false, snapshot});
      } catch {
        if (active) setState({loading:false, failed:true});
      } finally { window.clearTimeout(timer); }
    }
    void read();
    return () => { active = false; controller.abort(); window.clearTimeout(timer); };
  }, [enabled]);
  return state;
}
