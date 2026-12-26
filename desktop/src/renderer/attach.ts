/**
 * Anhänge im Chat: Bilder werden verkleinert mitgeschickt, alles andere geht in Stücken zum Server.
 * Ton wird vorher am PC abgeschrieben (Voiceo), von Videos gehen zusätzlich vier Bilder mit.
 */
import { useCallback, useRef, useState } from 'react';
import { app, call, errorText } from './api.ts';
import { jpeg } from './images.ts';
import { speech } from './recorder.ts';

export type Art = 'image' | 'audio' | 'video' | 'datei';

export interface Item {
  key: number;
  name: string;
  art: Art;
  /** Bild (verkleinert) bzw. Vorschaubild, JPEG in Base64 */
  data?: string;
  /** Bildschirmfoto vom Ausschnitt */
  shot?: boolean;
  /** Kennung der hochgeladenen Datei */
  id?: string;
  transcript?: string;
  frames?: string[];
  /** was gerade passiert; solange kann nicht gesendet werden */
  busy?: string;
  error?: string;
}

export interface Outgoing {
  images: string[];
  files: { id: string; transcript?: string }[];
}

const CHUNK = 512 * 1024;
const MAX_IMAGES = 12;

const base64 = (bytes: Uint8Array) => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};

export const artOf = (type: string): Art => (type.startsWith('image/') ? 'image' : type.startsWith('audio/') ? 'audio' : type.startsWith('video/') ? 'video' : 'datei');

async function upload(file: File, progress: (share: number) => void): Promise<string> {
  const { id } = await call<{ id: string }>('upload.start', { name: file.name, size: file.size, mime: file.type });
  for (let at = 0; at < file.size; at += CHUNK) {
    const part = new Uint8Array(await file.slice(at, at + CHUNK).arrayBuffer());
    await call('upload.chunk', { id, data: base64(part) });
    progress(Math.min(1, (at + part.length) / file.size));
  }
  await call('upload.done', { id });
  return id;
}

/** Was in der Aufnahme gesagt wird; ohne Voiceo oder ohne Tonspur gibt es keinen Text. */
async function transcribe(file: File): Promise<string | undefined> {
  if (file.size > 150 * 1024 * 1024) return undefined;
  try {
    await app('dictate.check');
    const parts: string[] = [];
    for (const wav of await speech(file, 60)) parts.push(await app<string>('transcribe', { wav }));
    return parts.join(' ').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Vier Bilder quer durchs Video, damit Eddie sieht, was darin passiert. */
async function frames(file: File): Promise<string[]> {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(file);
  const once = (event: string) =>
    new Promise<void>((done, fail) => {
      const timer = setTimeout(() => fail(new Error('Zeit')), 8000);
      video.addEventListener(event, () => (clearTimeout(timer), done()), { once: true });
    });
  try {
    const loaded = once('loadeddata');
    video.src = url;
    await loaded;
    const length = Number.isFinite(video.duration) ? video.duration : 0;
    const out: string[] = [];
    for (const share of [0.05, 0.35, 0.65, 0.95]) {
      const seeked = once('seeked');
      video.currentTime = length * share;
      await seeked;
      if (video.videoWidth) out.push(jpeg(video, 0, 0, video.videoWidth, video.videoHeight));
      if (!length) break;
    }
    return out;
  } catch {
    return [];
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function useAttachments() {
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<string | null>(null);
  const next = useRef(1);

  const change = (key: number, patch: Partial<Item>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const push = (item: Omit<Item, 'key'>) => {
    const key = next.current++;
    setItems((list) => [...list, { ...item, key }]);
    return key;
  };

  const addFile = async (file: File) => {
    const art = artOf(file.type);
    const name = file.name || (art === 'image' ? 'bild.png' : 'datei');
    if (art === 'image' && file.type !== 'image/svg+xml') {
      const key = push({ name, art, busy: 'wird gelesen' });
      try {
        const bitmap = await createImageBitmap(file);
        change(key, { data: jpeg(bitmap, 0, 0, bitmap.width, bitmap.height), busy: undefined });
      } catch {
        change(key, { busy: undefined, error: 'Dieses Bildformat geht nicht.' });
      }
      return;
    }
    const key = push({ name, art, busy: 'lädt hoch' });
    try {
      const id = await upload(file, (share) => change(key, { busy: `lädt hoch ${Math.round(share * 100)} %` }));
      change(key, { id });
      if (art === 'video') {
        const pictures = await frames(file);
        change(key, { frames: pictures, data: pictures[0] });
      }
      if (art === 'audio' || art === 'video') {
        change(key, { busy: 'wird abgeschrieben' });
        change(key, { transcript: await transcribe(file) });
      }
      change(key, { busy: undefined });
    } catch (failure) {
      change(key, { busy: undefined, error: errorText(failure) });
    }
  };

  const add = useCallback((files: Iterable<File>) => {
    setError(null);
    for (const file of files) void addFile(file);
  }, []);

  /** Ausschnitte vom Bildschirm sind schon fertige JPEGs. */
  const addShots = useCallback((data: string[]) => data.forEach((d) => push({ name: 'Ausschnitt', art: 'image', data: d, shot: true })), []);

  const remove = (key: number) => setItems((list) => list.filter((i) => i.key !== key));

  /** Was mitgeht; zu viele Bilder werden gemeldet statt still weggelassen. */
  const outgoing = (): Outgoing | null => {
    const usable = items.filter((i) => !i.error);
    const images = usable.flatMap((i) => (i.art === 'image' ? [i.data!] : (i.frames ?? [])));
    if (usable.filter((i) => i.art === 'image').length > MAX_IMAGES) {
      setError(`Höchstens ${MAX_IMAGES} Bilder auf einmal.`);
      return null;
    }
    return { images: images.slice(0, MAX_IMAGES), files: usable.filter((i) => i.id).map((i) => ({ id: i.id!, transcript: i.transcript })) };
  };

  return { items, error, add, addShots, remove, outgoing, clear: () => setItems([]), restore: setItems, busy: items.some((i) => i.busy) };
}
