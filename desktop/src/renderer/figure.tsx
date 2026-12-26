/** Eddies Figur und die daraus abgeleitete Akzentfarbe der ganzen Oberfläche. */
import { useId, useSyncExternalStore } from 'react';
import { DEFAULT_AVATAR, EYES, INK, mix, normalizeAvatar, onColor, shades, SHAPES, type Avatar } from '../../../shared/avatar.ts';

let current: Avatar = DEFAULT_AVATAR;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** Färbt Knöpfe, Schalter und Markierungen in Eddies Farbe. */
export function paintAccent(): void {
  const root = document.documentElement;
  const light = root.dataset.theme === 'light';
  root.style.setProperty('--eddie', current.color);
  root.style.setProperty('--ob-accent', current.color);
  root.style.setProperty('--ob-accent-text', mix(current.color, light ? '#000000' : '#ffffff', 0.32));
  root.style.setProperty('--ob-accent-soft', `${current.color}2e`);
  root.style.setProperty('--on-accent', onColor(current.color));
}

export function setAvatar(input: unknown): void {
  const next = normalizeAvatar(input);
  if (next.shape === current.shape && next.color === current.color && next.eyes === current.eyes) return;
  current = next;
  paintAccent();
  listeners.forEach((listener) => listener());
}

export const useAvatar = () => useSyncExternalStore(subscribe, () => current);

export type Mood = 'idle' | 'thinking' | 'listening' | 'happy' | 'asleep';

/** `look` zeigt eine andere Figur als die eingestellte (Auswahl in den Einstellungen). */
export function Eddie({ size = 44, mood = 'idle', look }: { size?: number; mood?: Mood; look?: Avatar }) {
  const saved = useAvatar();
  const avatar = look ?? saved;
  const id = `g${useId().replace(/[^a-z0-9]/gi, '')}`;
  const { light, base, dark } = shades(avatar.color);
  return (
    <svg className={`eddie is-${mood}`} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <radialGradient id={id} gradientUnits="userSpaceOnUse" cx="32" cy="26" r="78">
          <stop offset="0" stopColor={light} />
          <stop offset="0.55" stopColor={base} />
          <stop offset="1" stopColor={dark} />
        </radialGradient>
      </defs>
      <g className="eb">
        <path d={SHAPES[avatar.shape].d} fill={`url(#${id})`} />
        <g className="ee">
          {EYES[mood === 'happy' ? 'bogen' : avatar.eyes].eyes.map((eye, i) => (
            <g key={i} className="eye" style={{ transformOrigin: `${eye.cx}px ${eye.cy}px` }}>
              {eye.parts.map((part, n) => (
                <path key={n} d={part.d} fill={part.fill === 'ink' ? INK : '#fff'} />
              ))}
            </g>
          ))}
        </g>
      </g>
    </svg>
  );
}
