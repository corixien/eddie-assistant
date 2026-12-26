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

  const features = async (): Promise<string[]> => {
    const status = await call('/v1/status', {}, timeout);
    return Array.isArray(status.features) ? status.features.map(String) : [];
  };

  return {
    /** 'transcribe': Eddie nimmt selbst auf und Voiceo schreibt nur ab. 'voiceo': Voiceo nimmt auf. */
    async engine(): Promise<'transcribe' | 'voiceo'> {
      return (await features()).includes('transcribe') ? 'transcribe' : 'voiceo';
    },
    /** WAV (16 kHz, mono, 16 Bit) durch Voiceos Modell, Nachbearbeitung und Wörterbuch. */
    async transcribe(wav: Uint8Array): Promise<string> {
      const result = await call('/v1/transcribe', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array(wav) }, dictateTimeout);
      if (result.ok !== true) throw new Error(String(result.error || 'Voiceo konnte das nicht abschreiben.'));
      return String(result.text ?? '');
    },
    async dictate(): Promise<Dictation> {
      // ohne dieses Merkmal ignoriert Voiceo den Body und tippt trotzdem
      const quiet = (await features()).includes('insert');
      const result = await call('/v1/dictate', { method: 'POST', body: quiet ? JSON.stringify({ insert: false }) : null }, dictateTimeout);
      if (result.ok === false) throw new Error(String(result.error || 'Voiceo konnte nichts aufnehmen.'));
      return { text: String(result.text ?? ''), typed: !quiet };
    },
    stop: () => call('/v1/stop', { method: 'POST' }, timeout),
    /** Verwerfen; ältere Versionen kennen nur Beenden. */
    cancel: async () => call((await features()).includes('cancel') ? '/v1/cancel' : '/v1/stop', { method: 'POST' }, timeout),
  };
}
