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
  const despia = getDespia();
  const data = await despia(`readvault://?key=${VAULT_KEY}`, [VAULT_KEY]);
  const value = data?.[VAULT_KEY];
  return typeof value === 'string' ? value : null;
}

async function writeVault(appUserId: string): Promise<void> {
  const despia = getDespia();
  await despia(`setvault://?key=${VAULT_KEY}&value=${encodeURIComponent(appUserId)}&locked=false`);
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
  const despia = getDespia();
  const value = encodeURIComponent(JSON.stringify(aliases));
  await despia(`setvault://?key=${ALIASES_KEY}&value=${value}&locked=false`);
}

async function lockIdentity(): Promise<void> {
  const despia = getDespia();
  await despia(`setvault://?key=${IDENTITY_LOCKED_KEY}&value=true&locked=false`);
}

async function getPurchaseHistory(): Promise<PurchaseRecord[]> {
  const despia = getDespia();
  const data = await despia('getpurchasehistory://', ['restoredData']);
  const restored = data?.restoredData;
  return Array.isArray(restored) ? restored : [];
}

function recoverFromPurchases(purchases: PurchaseRecord[]): string | null {
  const withId = purchases.filter((p): p is PurchaseRecord & { externalUserId: string } =>
    Boolean(p.externalUserId)
  );
  const active = withId.find((p) => p.isActive);
  const recent = withId.sort((a, b) => {
    const da = a.purchaseDate ? new Date(a.purchaseDate).getTime() : 0;
    const db = b.purchaseDate ? new Date(b.purchaseDate).getTime() : 0;
    return db - da;
  })[0];
  return active?.externalUserId ?? recent?.externalUserId ?? null;
}

/**
 * Resolve user identity.
 * Priority: Storage Vault → Purchase History (RevenueCat) → Install ID.
 * Persists to vault. You plug the returned appUserId into RevenueCat, OneSignal, your backend, etc.
 */
export async function getAppUserId(): Promise<IdentityResult | null> {
  if (!isDespia()) return null;

  const despia = getDespia();
  const uuidResult = await despia('get-uuid://', ['uuid']);
  const installId = (uuidResult?.uuid as string) ?? 'unknown';
  let appUserId: string | null = null;
  let source: IdentitySource = 'new';

  // 1. Storage Vault
  try {
    const vaultId = await readVault();
    if (vaultId) {
      appUserId = vaultId;
      source = 'vault';
    }
  } catch {
    /* continue */
  }

  // 2. Restore from purchase history (default for all IDs)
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
    const purchaseWithId = purchases.find((p) => p.externalUserId);
    if (!purchaseWithId?.externalUserId) return null;

    const recoveredId = purchaseWithId.externalUserId;
    await despia(`setvault://?key=${VAULT_KEY}&value=${encodeURIComponent(recoveredId)}&locked=false`);
    await despia(`setvault://?key=${IDENTITY_LOCKED_KEY}&value=true&locked=false`);

    return { appUserId: recoveredId, aliases: await readAliases() };
  } catch {
    return null;
  }
}
