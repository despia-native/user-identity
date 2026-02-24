/** Source of the resolved app_user_id */
export type IdentitySource = 'vault' | 'restore' | 'new' | 'restore_button';

/** Result of identity resolution */
export interface IdentityResult {
  /** Main/canonical user ID – use this for RevenueCat, OneSignal, backend */
  appUserId: string;
  installId: string;
  source: IdentitySource;
  /** Alternate IDs linked to this user (for fraud detection, analytics) */
  aliases: string[];
}
