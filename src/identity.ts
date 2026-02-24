import { getDespia, isDespia } from './despia';
import type { IdentityResult, IdentitySource } from './types';

const VAULT_KEY = 'app_user_id';
const ALIASES_KEY = 'app_user_id_aliases';
const IDENTITY_LOCKED_KEY = 'identity_locked';

interface PurchaseRecord {
  externalUserId?: string;
  isActive?: boolean;
  purchaseDate?: string;
}

async function readVault(): Promise<string | null> {
  try {
    const despia = getDespia();
    const data = await despia(`readvault://?key=${VAULT_KEY}`, [VAULT_KEY]);
    const value = data?.[VAULT_KEY];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

async function writeVault(appUserId: string): Promise<void> {
  try {
    const despia = getDespia();
    await despia(`setvault://?key=${VAULT_KEY}&value=${encodeURIComponent(appUserId)}&locked=false`);
  } catch {
    /* continue */
  }
}

async function readAliases(): Promise<string[]> {
  try {
    const despia = getDespia();
    const data = await despia(`readvault://?key=${ALIASES_KEY}`, [ALIASES_KEY]);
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
    await despia(`setvault://?key=${ALIASES_KEY}&value=${value}&locked=false`);
  } catch {
    /* continue */
  }
}

async function lockIdentity(): Promise<void> {
  try {
    const despia = getDespia();
    await despia(`setvault://?key=${IDENTITY_LOCKED_KEY}&value=true&locked=false`);
  } catch {
    /* continue */
  }
}

async function getPurchaseHistory(): Promise<PurchaseRecord[]> {
  try {
    const despia = getDespia();
    const data = await despia('getpurchasehistory://', ['restoredData']);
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
  const syncInstallId = getInstallIdSync();
  const installIdPromise: Promise<string> =
    syncInstallId != null
      ? Promise.resolve(syncInstallId)
      : despia('get-uuid://', ['uuid']).then((r) => (r?.uuid as string) ?? `unknown-${Date.now()}`);

  // Fetch all three in parallel (faster) — resolution order below is unchanged for accuracy
  const [vaultId, purchases, installId] = await Promise.all([
    readVault(),
    getPurchaseHistory(),
    installIdPromise,
  ]);

  // Same priority as before: vault wins, then restore from purchases, then install ID (highly accurate)
  let appUserId: string | null = vaultId ?? null;
  let source: IdentitySource = appUserId ? 'vault' : 'new';
  if (!appUserId) {
    const recoveredId = recoverFromPurchases(purchases);
    if (recoveredId) {
      appUserId = recoveredId;
      source = 'restore';
      try {
        await lockIdentity();
      } catch {
        /* continue */
      }
    }
  }
  if (!appUserId) {
    appUserId = installId;
    source = 'new';
  }

  // Persist and read aliases in parallel
  const [, aliases] = await Promise.all([writeVault(appUserId), readAliases()]);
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
    await despia(`setvault://?key=${VAULT_KEY}&value=${encodeURIComponent(recoveredId)}&locked=false`);
    await despia(`setvault://?key=${IDENTITY_LOCKED_KEY}&value=true&locked=false`);

    return { appUserId: recoveredId, aliases: await readAliases() };
  } catch {
    return null;
  }
}
