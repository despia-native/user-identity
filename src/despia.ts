/**
 * Uses despia-native SDK for vault, purchase history, and device ID.
 * Requires: npm install despia-native
 */

import despia from 'despia-native';

export type DespiaBridge = typeof despia;

/** Returns the despia-native SDK instance. */
export function getDespia(): DespiaBridge {
  return despia;
}

/** Check if running in Despia native runtime */
export function isDespia(): boolean {
  if (typeof navigator === 'undefined') return false;
  return navigator.userAgent.toLowerCase().includes('despia');
}

/** Platform detection */
export function getPlatform(): 'ios' | 'android' | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('android')) return 'android';
  if (ua.includes('iphone') || ua.includes('ipad')) return 'ios';
  return null;
}
