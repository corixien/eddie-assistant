/**
 * Diktat über Voiceos lokale Schnittstelle (docs/integration.md im Voiceo-Repo).
 * POST /v1/dictate antwortet erst, wenn das Diktat endet, und das kann Minuten dauern.
 */

export interface Dictation {
  text: string;
  /** Voiceo hat den Text schon selbst ins aktive Feld getippt (Versionen ohne `insert`) */
  typed: boolean;
}

/** Voiceo selbst gibt nach 3 Minuten auf. */
const DICTATE_TIMEOUT = 200_000;

export function createVoiceo(base = 'http://127.0.0.1:17431', timeout = 5000, dictateTimeout = DICTATE_TIMEOUT) {
  const call = async (path: string, init: RequestInit, ms: number): Promise<any> => {
    try {
      const response = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(ms) });
      return await response.json().catch(() => ({}));
    } catch (failure) {
      throw new Error((failure as Error).name === 'TimeoutError' ? 'Voiceo antwortet nicht.' : 'Voiceo läuft nicht. Starte Voiceo und versuche es noch einmal.');
    }
  };

  return {
    async dictate(): Promise<Dictation> {
      const status = await call('/v1/status', {}, timeout);
      // ohne dieses Merkmal ignoriert Voiceo den Body und tippt trotzdem
      const quiet = Array.isArray(status.features) && status.features.includes('insert');
      const result = await call('/v1/dictate', { method: 'POST', body: quiet ? JSON.stringify({ insert: false }) : null }, dictateTimeout);
      if (result.ok === false) throw new Error(String(result.error || 'Voiceo konnte nichts aufnehmen.'));
      return { text: String(result.text ?? ''), typed: !quiet };
    },
    stop: () => call('/v1/stop', { method: 'POST' }, timeout),
  };
}
