/**
 * Diktat über Voiceos lokale Schnittstelle (docs/integration.md im Voiceo-Repo).
 * Eddie nimmt selbst auf und gibt Voiceo nur die Aufnahme zum Abschreiben. Voiceos eigene Aufnahme
 * (/v1/dictate) ruft Eddie nie auf: sie würde Voiceos Fenster öffnen.
 */

/** Eine lange Aufnahme abzuschreiben kann bei schlechtem Netz über eine Minute dauern. */
const TRANSCRIBE_TIMEOUT = 200_000;

export function createVoiceo(base = 'http://127.0.0.1:17431', timeout = 5000, transcribeTimeout = TRANSCRIBE_TIMEOUT) {
  const call = async (path: string, init: RequestInit, ms: number): Promise<any> => {
    try {
      const response = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(ms) });
      return await response.json().catch(() => ({}));
    } catch (failure) {
      throw new Error((failure as Error).name === 'TimeoutError' ? 'Voiceo antwortet nicht.' : 'Voiceo läuft nicht. Starte Voiceo und versuche es noch einmal.');
    }
  };

  return {
    /** Vor der Aufnahme: läuft Voiceo, und kann es abschreiben? */
    async check(): Promise<void> {
      const status = await call('/v1/status', {}, timeout);
      if (!Array.isArray(status.features) || !status.features.includes('transcribe'))
        throw new Error('Dieses Voiceo ist zu alt für das Diktat in Eddie. Bitte aktualisiere Voiceo.');
    },
    /** WAV (16 kHz, mono, 16 Bit) durch Voiceos Modell, Nachbearbeitung und Wörterbuch. */
    async transcribe(wav: Uint8Array): Promise<string> {
      const result = await call('/v1/transcribe', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: new Uint8Array(wav) }, transcribeTimeout);
      if (result.ok !== true) throw new Error(String(result.error || 'Voiceo konnte das nicht abschreiben.'));
      return String(result.text ?? '');
    },
  };
}
