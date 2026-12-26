/**
 * Diktat in der App: Aufnahme, Pegel und Beenden gehören Eddie; Modell, Nachbearbeitung und
 * Wörterbuch kommen von Voiceo. Voiceos eigenes Fenster geht dabei nie auf.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { app, errorText } from './api.ts';
import { record, type Recording } from './recorder.ts';

export type Phase = 'off' | 'recording' | 'writing';

const LIMIT = 180;

export function useDictation(onText: (text: string) => void) {
  const [phase, setPhase] = useState<Phase>('off');
  const [error, setError] = useState<string | null>(null);
  const run = useRef<{ recording: Recording; over: boolean } | null>(null);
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
      const text = await app<string>('transcribe', { wav: await now.recording.stop() });
      // inzwischen verworfen: der Text kommt nicht mehr ins Feld
      if (run.current !== now) return;
      if (text) deliver.current(text);
      end();
    } catch (failure) {
      if (run.current === now) end(failure);
    }
  }, [end]);

  const cancel = useCallback(() => {
    const now = run.current;
    if (!now) return;
    now.over = true;
    now.recording.cancel();
    end();
  }, [end]);

  const start = useCallback(async () => {
    if (run.current || starting.current) return;
    starting.current = true;
    setError(null);
    try {
      void app('dictating', { on: true });
      await app('dictate.check');
      run.current = { recording: await record(), over: false };
      setPhase('recording');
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
