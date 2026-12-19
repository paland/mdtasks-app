import type { GitHubConfig } from "./github.js";
import type { Op } from "./sync.js";

export interface Cache {
  content: string;
  sha: string | null;
}

const K = {
  config: "mdtasks.config",
  cache: "mdtasks.cache",
  queue: "mdtasks.queue",
  prefs: "mdtasks.prefs",
};

export interface Prefs {
  /** Show bills (tasks with the money bag emoji) in Today, Upcoming and Done, not just the Bills tab. */
  showBills: boolean;
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or unavailable: the app still works for this session */
  }
}

export const loadConfig = () => read<GitHubConfig>(K.config);
export const saveConfig = (c: GitHubConfig) => write(K.config, c);
export const loadCache = () => read<Cache>(K.cache);
export const saveCache = (c: Cache) => write(K.cache, c);
export const loadPrefs = (): Prefs => ({ showBills: false, ...read<Partial<Prefs>>(K.prefs) });
export const savePrefs = (p: Prefs) => write(K.prefs, p);
export const loadQueue = () => read<Op[]>(K.queue) ?? [];
export const saveQueue = (q: Op[]) => write(K.queue, q);

export function clearAll(): void {
  try {
    for (const k of Object.values(K)) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}
