/**
 * Bildschirmfoto mit Ausschnitt: Rahmen ziehen, an Ecken und Kanten anpassen, dazu schreiben,
 * gleich senden oder nur an den Chat hängen.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { app } from './api.ts';
import { jpeg } from './images.ts';
import { Icon } from './ui.tsx';

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Grab = (typeof HANDLES)[number] | 'move' | 'new';

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b);

/** Der Rahmen nach dem Ziehen an `grab` um (dx, dy). */
export function drag(start: Box, grab: Grab, sx: number, sy: number, x: number, y: number, width: number, height: number): Box {
  const dx = x - sx;
  const dy = y - sy;
  if (grab === 'move') return { ...start, x: clamp(start.x + dx, 0, width - start.w), y: clamp(start.y + dy, 0, height - start.h) };
  let left = grab === 'new' ? sx : start.x;
  let top = grab === 'new' ? sy : start.y;
  let right = grab === 'new' ? x : start.x + start.w;
  let bottom = grab === 'new' ? y : start.y + start.h;
  if (grab !== 'new') {
    if (grab.includes('w')) left += dx;
    if (grab.includes('e')) right += dx;
    if (grab.includes('n')) top += dy;
    if (grab.includes('s')) bottom += dy;
  }
  const [a, b] = [clamp(Math.min(left, right), 0, width), clamp(Math.max(left, right), 0, width)];
  const [c, d] = [clamp(Math.min(top, bottom), 0, height), clamp(Math.max(top, bottom), 0, height)];
  return { x: a, y: c, w: b - a, h: d - c };
}

export function Snip() {
  const [image, setImage] = useState('');
  const [box, setBox] = useState<Box | null>(null);
  const [text, setText] = useState('');
  const picture = useRef<HTMLImageElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const grabbed = useRef<{ grab: Grab; x: number; y: number; box: Box } | null>(null);
  const [dragging, setDragging] = useState(false);
  // aus „Fragen“ heraus geht das Bild nur dorthin, nie an Eddie
  const [target, setTarget] = useState<'chat' | 'quick' | null>(null);
  const quick = target === 'quick';

  useEffect(() => void app<string>('snip.image').then(setImage), []);
  useEffect(() => void app<'chat' | 'quick'>('snip.target').then(setTarget), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && void app('snip.close');
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  // das Feld unter dem Rahmen, sonst darüber, sonst unten in ihm
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const at = box ?? { x: 0, y: innerHeight * 0.7, w: innerWidth, h: 0 };
    const height = el.offsetHeight;
    const below = at.y + at.h + 12;
    const above = at.y - height - 12;
    el.style.top = `${below + height < innerHeight - 8 ? below : above > 8 ? above : innerHeight - height - 16}px`;
    el.style.left = `${clamp(at.x + at.w / 2 - el.offsetWidth / 2, 8, innerWidth - el.offsetWidth - 8)}px`;
  }, [box, dragging, image, target]);

  const finish = (send: boolean, toQuick = false) => {
    const img = picture.current;
    if (!img?.naturalWidth) return;
    const k = img.naturalWidth / img.clientWidth;
    const at = box ?? { x: 0, y: 0, w: img.clientWidth, h: img.clientHeight };
    void app('snip.done', { data: jpeg(img, at.x * k, at.y * k, at.w * k, at.h * k), text: toQuick ? '' : text.trim(), send, quick: toQuick });
  };

  return (
    <div
      className="snip"
      onPointerDown={(e) => {
        if (e.button !== 0 || panel.current?.contains(e.target as Node)) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const handle = (e.target as HTMLElement).dataset.handle as Grab | undefined;
        const inside = box && e.clientX > box.x && e.clientX < box.x + box.w && e.clientY > box.y && e.clientY < box.y + box.h;
        grabbed.current = { grab: handle ?? (inside ? 'move' : 'new'), x: e.clientX, y: e.clientY, box: box ?? { x: 0, y: 0, w: 0, h: 0 } };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const g = grabbed.current;
        if (g) setBox(drag(g.box, g.grab, g.x, g.y, e.clientX, e.clientY, innerWidth, innerHeight));
      }}
      onPointerUp={() => {
        grabbed.current = null;
        setDragging(false);
        setBox((b) => (b && b.w > 6 && b.h > 6 ? b : null));
        field.current?.focus();
      }}
      onContextMenu={(e) => (e.preventDefault(), void app('snip.close'))}
    >
      {image && <img ref={picture} className="snip-picture" src={image} alt="Bildschirmfoto" draggable={false} />}
      {box ? (
        <div className="snip-box" style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
          {HANDLES.map((h) => (
            <span key={h} data-handle={h} className={`snip-handle ${h}`} />
          ))}
          <span className="snip-size ob-num">
            {Math.round(box.w)} × {Math.round(box.h)}
          </span>
        </div>
      ) : (
        <div className="snip-veil">
          <p>Zieh einen Rahmen um das, {quick ? 'wonach du fragen willst' : 'was Eddie sehen soll'}. Esc bricht ab.</p>
        </div>
      )}
      <form
        ref={panel}
        className={quick ? 'snip-panel slim' : 'snip-panel'}
        style={{ visibility: dragging || !image || !target ? 'hidden' : 'visible' }}
        onSubmit={(e) => {
          e.preventDefault();
          finish(!quick, quick);
        }}
      >
        {quick ? (
          <button type="submit" className="ob-btn" data-variant="primary" autoFocus>
            {box ? 'Ausschnitt kopieren' : 'Ganzen Bildschirm kopieren'}
          </button>
        ) : (
          <>
            <input ref={field} className="ob-input" autoFocus placeholder={box ? 'Frag Eddie etwas dazu …' : 'Ganzer Bildschirm: was soll Eddie wissen?'} aria-label="Nachricht zum Bildschirmfoto" value={text} onChange={(e) => setText(e.target.value)} />
            <button type="button" className="ob-btn" title="Bild kopieren und „Fragen“ öffnen" onClick={() => finish(false, true)}>
              Zu Fragen
            </button>
            <button type="button" className="ob-btn" onClick={() => finish(false)}>
              An den Chat
            </button>
            <button type="submit" className="ob-btn" data-variant="primary">
              Senden
            </button>
          </>
        )}
        <button type="button" className="ob-btn" data-variant="ghost" data-size="icon" aria-label="Abbrechen" title="Abbrechen (Esc)" onClick={() => void app('snip.close')}>
          <Icon name="close" />
        </button>
      </form>
    </div>
  );
}
