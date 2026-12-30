/** Zugriff auf den Hauptprozess und gemeinsame React-Haken. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Avatar } from '../../../shared/avatar.ts';
import type { Approval, ChatMessage } from '../../../shared/protocol.ts';

declare global {
  interface Window {
    eddie: {
      /** am Handy: dieselbe Oberfläche in der App, ohne Electron */
      platform?: 'phone';
      theme?: 'light' | 'dark';
      call<T = any>(method: string, params?: unknown): Promise<T>;
      app<T = any>(action: string, params?: unknown): Promise<T>;
      on(listener: (name: string, data: any) => void): () => void;
    };
    ob: { icon(name: string): SVGElement };
  }
}

export const onPhone = () => window.eddie.platform === 'phone';
export const call = <T = any,>(method: string, params?: unknown) => window.eddie.call<T>(method, params);
export const app = <T = any,>(action: string, params?: unknown) => window.eddie.app<T>(action, params);

/** Electron verpackt Fehler; der Mensch soll nur den Satz sehen. */
export const errorText = (error: unknown) => String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');

export interface AppState {
  mode: 'unset' | 'remote' | 'local';
  url: string;
  connection: 'connecting' | 'online' | 'offline' | 'rejected';
  deviceName: string;
  pinned: boolean;
  autostart: boolean;
  allowControl: boolean;
  allowRemote: boolean;
  backupCopy: boolean;
  lastBackup: number;
  localModel: string;
  /** wann Claude Code auf diesem Gerät nachfragt */
  localAsk: 'never' | 'risky' | 'always';
  quickInApp: boolean;
  avatar: Avatar;
  dockVisible: boolean;
  hosting: { running: boolean; error: string | null };
  lan: boolean;
  version: string;
}

export function useEvent(name: string, handler: (data: any) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => window.eddie.on((event, data) => event === name && ref.current(data)), [name]);
}

export function useAppState(): AppState | null {
  const [state, setState] = useState<AppState | null>(null);
  useEvent('state', setState);
  useEffect(() => void app<AppState>('state').then(setState), []);
  return state;
}

/** Lädt etwas vom Server, neu bei jeder Änderung der genannten Art und nach dem Wiederverbinden. */
export function useServer<T>(method: string, params: unknown = undefined, kinds: string[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(params ?? null);
  const latest = useRef(0);
  const reload = useCallback(() => {
    const n = ++latest.current;
    return call<T>(method, JSON.parse(key) ?? undefined).then(
      (result) => n === latest.current && (setData(result), setError(null)),
      (failure) => n === latest.current && setError(errorText(failure)),
    );
  }, [method, key]);
  useEffect(() => void reload(), [reload]);
  useEvent('changed', (d) => kinds.includes(d.what) && void reload());
  useEvent('state', (s) => s.connection === 'online' && error && void reload());
  return { data, error, reload };
}

export type PendingApproval = Pick<Approval, 'id' | 'title' | 'detail' | 'canRemember'> & { local: boolean };

export function useApprovals(): PendingApproval[] {
  const [list, setList] = useState<PendingApproval[]>([]);
  useEvent('approvals', setList);
  useEffect(() => void app<PendingApproval[]>('approvals').then(setList), []);
  return list;
}

export interface ChatState {
  messages: ChatMessage[];
  streaming: string;
  activity: string | null;
  busy: boolean;
  work: string | null;
  error: string | null;
  /** der Verlauf ist noch unterwegs: dann gehört die Leer-Ansicht nicht hin */
  loading: boolean;
  send(text: string, via?: 'text' | 'voice' | 'screen', images?: string[], files?: { id: string; transcript?: string }[]): Promise<boolean>;
  stop(): void;
}

export function useChat(): ChatState {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState('');
  const [activity, setActivity] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** was Eddie neben dem Gespräch tut, z. B. beim Zusammenfassen */
  const [work, setWork] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    call<ChatMessage[]>('chat.history', { limit: 80 }).then(
      (history) => (setMessages(history), setError(null), setLoading(false)),
      (failure) => (setError(errorText(failure)), setLoading(false)),
    );
  }, []);
  useEffect(load, [load]);
  // wer erst jetzt hinschaut, sieht trotzdem, dass Eddie schon dran ist
  const catchUp = useCallback(() => {
    call<{ busy: boolean; activity: string | null; streaming: string; work: string | null }>('chat.state').then(
      (now) => (setBusy(now.busy), setActivity(now.activity), setStreaming(now.streaming), setWork(now.work)),
      () => {},
    );
  }, []);
  useEffect(catchUp, [catchUp]);
  useEvent('state', (s) => s.connection === 'online' && (load(), catchUp()));
  useEvent('chat.work', (d) => setWork(d.label));
  useEvent('chat.message', (m: ChatMessage) => {
    setMessages((list) => (list.some((x) => x.id === m.id) ? list : [...list, m]));
    if (m.role !== 'user') setStreaming('');
  });
  useEvent('chat.delta', (d) => setStreaming((text) => text + d.text));
  useEvent('chat.activity', (d) => setActivity(d.label));
  useEvent('chat.busy', (d) => {
    setBusy(d.busy);
    if (!d.busy) (setActivity(null), setStreaming(''));
  });

  return {
    messages,
    streaming,
    activity,
    busy,
    work,
    error,
    loading,
    async send(text, via = 'text', images, files) {
      try {
        await call('chat.send', { text, via, images: images?.map((data) => ({ data, mediaType: 'image/jpeg' })), files });
        setError(null);
        return true;
      } catch (failure) {
        setError(errorText(failure));
        return false;
      }
    },
    stop: () => void call('chat.stop').catch(() => {}),
  };
}

export const time = (ts: number) => new Date(ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

export function when(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000);
  const day = days === 0 ? 'heute' : days === 1 ? 'morgen' : days === -1 ? 'gestern' : d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
  return `${day}, ${time(ts)}`;
}
