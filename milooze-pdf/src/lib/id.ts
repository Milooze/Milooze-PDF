let counter = 0;

/** Identifiant court, unique dans la session et entre sessions (horodatage + aléa). */
export function uid(prefix = ''): string {
  counter = (counter + 1) % 1296;
  const rand =
    typeof crypto !== 'undefined' && 'getRandomValues' in crypto
      ? Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => (b % 36).toString(36)).join('')
      : Math.random().toString(36).slice(2, 8);
  return `${prefix}${Date.now().toString(36)}${counter.toString(36).padStart(2, '0')}${rand}`;
}
