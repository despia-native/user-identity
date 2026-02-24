/**
 * @despia/user-identity
 *
 * Resolves and persists app_user_id. You plug the value into RevenueCat, OneSignal, your backend, etc.
 */

export type { IdentityResult, IdentitySource } from './types';
export { isDespia, getPlatform } from './despia';
export { getAppUserId as userIdentity, getAppUserId, setAppUserId, linkAlias, restore } from './identity';
