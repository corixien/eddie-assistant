/**
 * Verschlüsselt Geheimnisse direkt für den Keeper. Der Server, auf dem Claude läuft, reicht sie nur durch.
 * Format: k = RSA-OAEP(SHA-256) über den AES-Schlüssel, data = AES-256-GCM-Text mit Prüfsumme am Ende.
 */
export interface Sealed {
  k: string;
  iv: string;
  data: string;
}

const b64 = (bytes: ArrayBuffer | Uint8Array) => {
  let out = '';
  for (const b of new Uint8Array(bytes)) out += String.fromCharCode(b);
  return btoa(out);
};
const bytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function seal(publicKey: string, payload: Record<string, unknown>): Promise<Sealed> {
  const rsa = await crypto.subtle.importKey('spki', bytes(publicKey), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(JSON.stringify({ ...payload, ts: Date.now() })));
  const raw = await crypto.subtle.exportKey('raw', aes);
  return { k: b64(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, rsa, raw)), iv: b64(iv), data: b64(data) };
}

/** Kurzer Fingerabdruck zum Vergleichen mit der Ausgabe auf dem Server. */
export async function fingerprint(publicKey: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes(publicKey));
  return [...new Uint8Array(hash)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join(' ');
}
