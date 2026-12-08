/**
 * Share refresh only inside one SSR request and credential snapshot.
 * Browser calls share an in-flight refresh within the current tab.
 */
export function createRefreshCoordinator<T>() {
  const requests = new WeakMap<object, Map<string, Promise<T>>>();
  let browser: Promise<T> | undefined;

  return {
    run(server: boolean, request: object | undefined, credentials: string, start: () => Promise<T>): Promise<T> {
      if (server) {
        if (!request) return Promise.resolve().then(start);
        let scoped = requests.get(request);
        if (!scoped) {
          scoped = new Map();
          requests.set(request, scoped);
        }
        const existing = scoped.get(credentials);
        if (existing) return existing;
        const pending = Promise.resolve().then(start);
        scoped.set(credentials, pending);
        return pending;
      }
      if (!browser) {
        browser = Promise.resolve().then(start).finally(() => { browser = undefined; });
      }
      return browser;
    },
  };
}

export function classifyRefresh(status: number): "retry" | "unauthorized" | "unavailable" {
  if (status >= 200 && status < 300) return "retry";
  if (status === 401) return "unauthorized";
  return "unavailable";
}

/** Cross-tab coordination for browser requests on the same origin.
 * Recheck the read-only session endpoint while holding the lock; a different
 * tab may already have refreshed the HttpOnly cookies. No tokens cross tabs.
 */
export async function refreshAcrossTabs<T>(
  lock: ((operation: () => Promise<T>) => Promise<T>) | undefined,
  check: () => Promise<T>,
  refresh: () => Promise<T>,
  status: (value: T) => number,
): Promise<T> {
  if (!lock) return refresh();
  return lock(async () => {
    const current = await check();
    return status(current) === 401 ? refresh() : current;
  });
}
