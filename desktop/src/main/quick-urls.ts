/** Die Adressen rund um „Fragen“, ohne Electron, damit sie sich prüfen lassen. */
export const CLAUDE = 'https://claude.ai';

/** Ein neuer Chat; der Text steht im Feld, abschicken muss der Mensch. */
export const newChat = (base: string, text = '') => `${base}/new${text ? `?q=${encodeURIComponent(text.slice(0, 6000))}` : ''}`;

/** Dieselbe Stelle in der Claude-App (claude://), sonst ein neuer Chat dort. */
export function appLink(url: string, base = CLAUDE): string {
  if (url === base || url.startsWith(`${base}/`)) return `claude://claude.ai${url.slice(base.length).replace(/^\/?$/, '/new')}`;
  return 'claude://claude.ai/new';
}

/** Fenster, die zum Anmelden gehören, dürfen als eigenes Fenster aufgehen. Alles andere öffnet der Browser. */
export function isSignIn(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && /^(([a-z0-9-]+\.)*(claude\.ai|anthropic\.com)|accounts\.google\.com|appleid\.apple\.com)$/.test(hostname);
  } catch {
    return false;
  }
}
