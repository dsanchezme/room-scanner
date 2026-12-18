/**
 * Developer options: tools and modes most people never need (the AR tracking test, the compass
 * orbit on phones that have AR). Off by default, switched on in Settings → For developers, and
 * kept on this device only.
 */

const KEY = 'roomScanner.developer';

export function isDeveloper(): boolean {
  return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1';
}

export function setDeveloper(on: boolean) {
  if (on) localStorage.setItem(KEY, '1');
  else localStorage.removeItem(KEY);
}
