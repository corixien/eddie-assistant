/**
 * Diktat in der App: Aufnahme, Pegel und Beenden gehören Eddie; Modell, Nachbearbeitung und
 * Wörterbuch kommen von Voiceo. Kann die installierte Voiceo-Version das noch nicht, nimmt sie
 * selbst auf, und Eddie zeigt trotzdem seine eigene Anzeige.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { app, errorText } from './api.ts';
import { record, type Recording } from './recorder.ts';

export type Phase = 'off' | 'recording' | 'writing';

const LIMIT = 180;

export function useDictation(onText: (text: string) => void) {
  const [phase, setPhase] = useState<Phase>('off');
  const [error, setError] = useState<string | null>(null);
  const run = useRef<{ recording: Recording; legacy: Promise<{ text: string; typed: boolean }> | null; over: boolean } | null>(null);
  const starting = useRef(false);
  const deliver = useRef(onText);
  deliver.current = onText;

  const end = useCallback((failure?: unknown) => {
    run.current = null;
    setPhase('off');
    if (failure) setError(errorText(failure));
    void app('dictating', { on: false });
  }, []);

  const finish = useCallback(async () => {
    const now = run.current;
    if (!now || now.over) return;
    now.over = true;
    setPhase('writing');
    try {
      if (now.legacy) {
        now.recording.cancel();
        await app('dictate.stop');
        const { text, typed } = await now.legacy;
        if (text && !typed) deliver.current(text);
      } else {
        const text = await app<string>('transcribe', { wav: await now.recording.stop() });
        if (text) deliver.current(text);
      }
      if (run.current === now) end();
    } catch (failure) {
      if (run.current === now) end(failure);
    }
  }, [end]);

  const cancel = useCallback(() => {
    const now = run.current;
    if (!now) return;
    now.over = true;
    now.recording.cancel();
    if (now.legacy) void app('dictate.cancel').catch(() => {});
    end();
  }, [end]);

  const start = useCallback(async () => {
    if (run.current || starting.current) return;
    starting.current = true;
    setError(null);
    try {
      void app('dictating', { on: true });
      const engine = await app<'transcribe' | 'voiceo'>('dictate.engine');
      const recording = await record();
      const now = { recording, legacy: null as Promise<{ text: string; typed: boolean }> | null, over: false };
      run.current = now;
      setPhase('recording');
      if (engine === 'voiceo') {
        now.legacy = app<{ text: string; typed: boolean }>('dictate');
        // Voiceo kann von selbst aufhören (Stille, Fehler)
        now.legacy.then(
          (result) => {
            if (run.current !== now || now.over) return;
            recording.cancel();
            if (result.text && !result.typed) deliver.current(result.text);
            end();
          },
          (failure) => {
            if (run.current !== now || now.over) return;
            recording.cancel();
            end(failure);
          },
        );
      }
    } catch (failure) {
      end(failure);
    } finally {
      starting.current = false;
    }
  }, [end]);

  const level = useCallback(() => run.current?.recording.level() ?? 0, []);
  useEffect(() => () => cancel(), [cancel]);
  return { phase, error, start, finish, cancel, level, limit: LIMIT };
}
