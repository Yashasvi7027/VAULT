import { useEffect, useState } from 'react';

type Listener = (needRefresh: boolean) => void;

let needRefreshState = false;
let applyUpdateFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
const listeners = new Set<Listener>();

export function notifyPwaNeedRefresh(
  updateFn: (reloadPage?: boolean) => Promise<void>
): void {
  needRefreshState = true;
  applyUpdateFn = updateFn;
  listeners.forEach((fn) => fn(true));
}

export function dismissPwaUpdate(): void {
  needRefreshState = false;
  listeners.forEach((fn) => fn(false));
}

export async function triggerPwaUpdate(): Promise<void> {
  if (applyUpdateFn) {
    await applyUpdateFn(true);
  }
}

export function usePwaUpdate() {
  const [needRefresh, setNeedRefresh] = useState(needRefreshState);

  useEffect(() => {
    listeners.add(setNeedRefresh);
    return () => {
      listeners.delete(setNeedRefresh);
    };
  }, []);

  return {
    needRefresh,
    applyUpdate: triggerPwaUpdate,
    dismissUpdate: dismissPwaUpdate,
  };
}
