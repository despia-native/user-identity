import { getDespia, isDespia } from './despia';
import type { IdentityResult, IdentitySource } from './types';

const VAULT_KEY = 'app_user_id';
const ALIASES_KEY = 'app_user_id_aliases';
const IDENTITY_LOCKED_KEY = 'identity_locked';

/** Timeout for native bridge calls so the app never hangs with no callback. */
const NATIVE_TIMEOUT_MS = 8000;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

interface PurchaseRecord {
  externalUserId?: string;
  isActive?: boolean;
  purchaseDate?: string;
}

async function readVault(): Promise<string | null> {
  try {
    const despia = getDespia();
    const data = await withTimeout(
      despia(`readvault://?key=${VAULT_KEY}`, [VAULT_KEY]),
      NATIVE_TIMEOUT_MS,
      {} as Record<string, unknown>
    );
    const value = data?.[VAULT_KEY];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

async function writeVault(appUserId: string): Promise<void> {
  try {
    const despia = getDespia();
    await withTimeout(
      despia(`setvault://?key=${VAULT_KEY}&value=${encodeURIComponent(appUserId)}&locked=false`),
      NATIVE_TIMEOUT_MS,
      undefined
    );
  } catch {
    /* continue */
  }
}

async function readAliases(): Promise<string[]> {
  try {
    const despia = getDespia();
    const data = await withTimeout(
      despia(`readvault://?key=${ALIASES_KEY}`, [ALIASES_KEY]),
      NATIVE_TIMEOUT_MS,
      {} as Record<string, unknown>
    );
    const raw = data?.[ALIASES_KEY];
    if (typeof raw !== 'string') return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function writeAliases(aliases: string[]): Promise<void> {
  try {
    const despia = getDespia();
    const value = encodeURIComponent(JSON.stringify(aliases));
    await withTimeout(
      despia(`setvault://?key=${ALIASES_KEY}&value=${value}&locked=false`),
      NATIVE_TIMEOUT_MS,
      undefined
    );
  } catch {
    /* continue */
  }
}

async function lockIdentity(): Promise<void> {
  try {
    const despia = getDespia();
    await withTimeout(
      despia(`setvault://?key=${IDENTITY_LOCKED_KEY}&value=true&locked=false`),
      NATIVE_TIMEOUT_MS,
      undefined
    );
  } catch {
    /* continue */
  }
}

async function getPurchaseHistory(): Promise<PurchaseRecord[]> {
  try {
    const despia = getDespia();
    const data = await withTimeout(
      despia('getpurchasehistory://', ['restoredData']),
      NATIVE_TIMEOUT_MS,
      {} as Record<string, unknown>
    );
    const restored = data?.restoredData;
    return Array.isArray(restored) ? restored : [];
  } catch {
    return [];
  }
}

/** RevenueCat anonymous placeholder; prefer real external IDs. */
function isRcAnonymous(id: string): boolean {
  return id === '$RCAnonymous' || id.startsWith('$RC');
}

function recoverFromPurchases(purchases: PurchaseRecord[]): string | null {
  const withId = purchases.filter((p): p is PurchaseRecord & { externalUserId: string } =>
    Boolean(p.externalUserId && p.externalUserId.trim() !== '')
  );
  const withNonAnonymous = withId.filter((p) => !isRcAnonymous(p.externalUserId));
  const sortedByDate = (arr: typeof withId) =>
    [...arr].sort((a, b) => {
      const da = a.purchaseDate ? new Date(a.purchaseDate).getTime() : 0;
      const db = b.purchaseDate ? new Date(b.purchaseDate).getTime() : 0;
      return db - da;
    });
  // Prefer: active + non‑anonymous > recent + non‑anonymous > active + anonymous > recent + anonymous
  const activeNonAnon = withNonAnonymous.find((p) => p.isActive);
  if (activeNonAnon) return activeNonAnon.externalUserId;
  const recentNonAnon = sortedByDate(withNonAnonymous)[0];
  if (recentNonAnon) return recentNonAnon.externalUserId;
  const activeAnon = withId.find((p) => p.isActive && isRcAnonymous(p.externalUserId));
  if (activeAnon) return activeAnon.externalUserId;
  const recentAnon = sortedByDate(withId)[0];
  return recentAnon?.externalUserId ?? null;
}

/**
 * Resolve user identity.
 * Priority: (1) Storage Vault first — if nothing in vault, (2) restore from purchase history, (3) then install ID.
 * Persists to vault. You plug the returned appUserId into RevenueCat, OneSignal, your backend, etc.
 */
/** Get install ID: window.uuid (before despia loads) > despia.uuid > get-uuid (slow). */
function getInstallIdSync(): string | null {
  if (typeof window !== 'undefined') {
    const win = window as { uuid?: string };
    const id = win?.uuid;
    if (typeof id === 'string' && id.trim() !== '') return id;
  }
  try {
    const despia = getDespia() as { uuid?: string };
    const id = despia?.uuid;
    if (typeof id === 'string' && id.trim() !== '') return id;
  } catch {
    /* continue */
  }
  return null;
}

export async function getAppUserId(): Promise<IdentityResult | null> {
  if (!isDespia()) return null;

  const despia = getDespia();
  let installId: string = getInstallIdSync() ?? '';
  if (!installId) {
    const uuidResult = await withTimeout(
      despia('get-uuid://', ['uuid']),
      NATIVE_TIMEOUT_MS,
      {} as Record<string, unknown>
    );
    installId = (uuidResult?.uuid as string) ?? `unknown-${Date.now()}`;
  }
  let appUserId: string | null = null;
  let source: IdentitySource = 'new';

  // 1. Vault first (highest priority — iCloud/Android backup)
  try {
    const vaultId = await readVault();
    if (vaultId) {
      appUserId = vaultId;
      source = 'vault';
    }
  } catch {
    /* continue */
  }

  // 2. If nothing in vault: restore from purchase history
  if (!appUserId) {
    try {
      const purchases = await getPurchaseHistory();
      const recoveredId = recoverFromPurchases(purchases);
      if (recoveredId) {
        appUserId = recoveredId;
        source = 'restore';
        await lockIdentity();
      }
    } catch {
      /* continue */
    }
  }

  // 3. Install ID fallback
  if (!appUserId) {
    appUserId = installId;
    source = 'new';
  }

  try {
    await writeVault(appUserId);
  } catch {
    /* continue */
  }

  const aliases = await readAliases();
  return { appUserId, installId, source, aliases };
}

/**
 * Set/link an app_user_id (e.g. from login, account, or backend).
 * Persists to vault so future getAppUserId() returns it.
 */
export async function setAppUserId(appUserId: string): Promise<void> {
  if (!isDespia()) return;
  await writeVault(appUserId);
}

/**
 * Link an alternate ID to this user (e.g. when backend merges users).
 * Stored in vault. Returned as aliases in getAppUserId().
 */
export async function linkAlias(aliasId: string): Promise<void> {
  if (!isDespia()) return;
  if (!aliasId || aliasId.trim() === '') return;

  const aliases = await readAliases();
  const main = await readVault();
  if (aliasId === main || aliases.includes(aliasId)) return;

  aliases.push(aliasId);
  await writeAliases(aliases);
}

/**
 * Restore from purchase history (e.g. "Restore purchases" button).
 * Returns recovered appUserId if found. You plug it in elsewhere.
 */
export async function restore(): Promise<{ appUserId: string; aliases: string[] } | null> {
  if (!isDespia()) return null;

  try {
    const despia = getDespia();
    const purchases = await getPurchaseHistory();
    const recoveredId = recoverFromPurchases(purchases);
    if (!recoveredId) return null;
    await withTimeout(
      despia(`setvault://?key=${VAULT_KEY}&value=${encodeURIComponent(recoveredId)}&locked=false`),
      NATIVE_TIMEOUT_MS,
      undefined
    );
    await withTimeout(
      despia(`setvault://?key=${IDENTITY_LOCKED_KEY}&value=true&locked=false`),
      NATIVE_TIMEOUT_MS,
      undefined
    );

    return { appUserId: recoveredId, aliases: await readAliases() };
  } catch {
    return null;
  }
}
