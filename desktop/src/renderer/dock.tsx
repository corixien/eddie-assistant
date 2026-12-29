/**
 * Der Dock an der Bildschirmkante. Reiter und Chat sind eine einzige Form, die aus der Kante wächst:
 * Federn bewegen Tiefe, Ober- und Unterkante, und die Geschwindigkeit wölbt die Vorderseite. Am Reiter lässt er
 * sich versetzen: Er reißt als freier Tropfen ab, fliegt zur anderen Seite und saugt sich dort wieder an die Kante.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { app, useApprovals, useAppState, useEvent } from './api.ts';
import { useWho, type Who } from './local.tsx';
import { ChatPanel } from './popups.tsx';
import { Eddie, Icon, type Mood } from './ui.tsx';

const TAB_DEPTH = 58;
/** So hoch wie tief: um Eddie bleibt an allen Seiten gleich viel Platz. */
const TAB_HEIGHT = 58;
const INSET = 26;
/** Der freie Tropfen ist so groß wie der Reiter. */
const DROP = TAB_HEIGHT / 2;
/** Ab diesem Abstand zur Kante greift er nach ihr. */
const REACH = 70;
/** Ruht die Maus auf dem Reiter, wächst er zu den drei Wegen: so tief und so hoch. */
const FAN_DEPTH = 150;
/** so hoch, dass die Symbole oben, unten und zur Kante gleich viel Abstand haben (9 px) */
const FAN_HEIGHT = 162;
const FAN_WAIT = 300;
const FAN_LEAVE = 220;

export type Edge = 'left' | 'right';
interface Layout {
  edge: Edge;
  /** Mitte des Reiters, von oben im Fenster gemessen */
  tab: number;
}

interface Spring {
  x: number;
  v: number;
}

/** Unterwegs: an der Maus (`drag`) oder im Flug zur neuen Kante (`land`). Koordinaten im Fenster, das dann den Bildschirm füllt. */
interface Float {
  phase: 'drag' | 'land';
  x: Spring;
  y: Spring;
  /** Wo die Maus ist, und wie weit der Tropfen daneben hängt (das schrumpft). */
  cursor: { x: number; y: number };
  off: { x: number; y: number };
  /** So breit ist das Fenster, das den Bildschirm füllt: woran man Koordinaten darin erkennt. */
  width: number;
  target?: { edge: Edge; x: number; y: number };
}

function step(s: Spring, target: number, k: number, c: number, dt: number): void {
  s.v += (k * (target - s.x) - c * s.v) * dt;
  s.x += s.v * dt;
}

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Die Form in „Abstand von der Kante“ (u) und Höhe (y). `bulge` wölbt die Vorderseite. */
export function shape(edge: Edge, width: number, depth: number, top: number, bottom: number, bulge: number): string {
  const x = (u: number) => Math.round((edge === 'right' ? width - u : u) * 10) / 10;
  const n = (v: number) => Math.round(v * 10) / 10;
  const p = (u: number, v: number) => `${x(u)} ${n(v)}`;
  const height = Math.max(bottom - top, 40);
  const corner = Math.min(26, depth / 2, height / 2);
  // die Schultern schwingen nach außen in die Kante
  const shoulder = Math.min(20, Math.max(depth - corner, 4));
  const k = corner * 0.45;
  const mid = top + height / 2;
  return (
    `M ${p(-2, top - shoulder)} ` +
    `C ${p(0, top - shoulder * 0.35)} ${p(shoulder * 0.45, top)} ${p(shoulder, top)} ` +
    `L ${p(depth - corner, top)} ` +
    `C ${p(depth - k, top)} ${p(depth, top + k)} ${p(depth, top + corner)} ` +
    `C ${p(depth + bulge, mid - height / 6)} ${p(depth + bulge, mid + height / 6)} ${p(depth, top + height - corner)} ` +
    `C ${p(depth, top + height - k)} ${p(depth - k, top + height)} ${p(depth - corner, top + height)} ` +
    `L ${p(shoulder, top + height)} ` +
    `C ${p(shoulder * 0.45, top + height)} ${p(0, top + height + shoulder * 0.35)} ${p(-2, top + height + shoulder)} Z`
  );
}

const round = (v: number) => Math.round(v * 10) / 10;

/**
 * Der Tropfen, der Abstand `u` von der Kante hat. Weit weg ist er rund (und streckt sich in Flugrichtung); nah an der
 * Kante wächst ihm ein Hals dorthin, der bei `u = DROP` genau die Form des Reiters ergibt.
 */
export function drop(edge: Edge, width: number, u: number, y: number, vx = 0, vy = 0): string {
  const x = (v: number) => round(edge === 'right' ? width - v : v);
  const r = DROP;
  const attach = clamp(1 - (u - r) / REACH, 0, 1);
  if (attach <= 0) {
    const stretch = Math.min(Math.hypot(vx, vy) * 0.00012, 0.22);
    const rx = r * (1 + stretch);
    const ry = r * (1 - stretch * 0.6);
    const angle = Math.atan2(vy, vx);
    const cx = x(u);
    const dx = Math.cos(angle) * rx;
    const dy = Math.sin(angle) * rx;
    const arc = `A ${round(rx)} ${round(ry)} ${round((angle * 180) / Math.PI)} 1 0`;
    return `M ${round(cx - dx)} ${round(y - dy)} ${arc} ${round(cx + dx)} ${round(y + dy)} ${arc} ${round(cx - dx)} ${round(y - dy)} Z`;
  }
  const phi = lerp(0.35, Math.PI / 2, attach);
  const base = lerp(3, r + 20, attach ** 1.6);
  const px = u - r * Math.cos(phi);
  const high = r * Math.sin(phi);
  const pull = Math.max(Math.min(px, r) * 0.55, 0);
  const tx = -Math.sin(phi) * pull;
  const ty = Math.cos(phi) * pull;
  const sweep = edge === 'right' ? 0 : 1;
  const large = phi < Math.PI / 2 - 0.001 ? 1 : 0;
  return (
    `M ${x(-2)} ${round(y - base)} ` +
    `C ${x(0)} ${round(y - base * 0.45)} ${x(px + tx)} ${round(y - high + ty)} ${x(px)} ${round(y - high)} ` +
    `A ${r} ${r} 0 ${large} ${sweep} ${x(px)} ${round(y + high)} ` +
    `C ${x(px + tx)} ${round(y + high - ty)} ${x(0)} ${round(y + base * 0.45)} ${x(-2)} ${round(y + base)} Z`
  );
}

export function Dock() {
  const approvals = useApprovals();
  const state = useAppState();
  const [layout, setLayout] = useState<Layout>({ edge: 'right', tab: 300 });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const [unread, setUnread] = useState(false);
  const [fan, setFan] = useState(false);
  const [who, setWho] = useWho();
  // ganz offen und still: erst dann darf eine eingebettete Seite darüber
  const [settled, setSettled] = useState(false);
  const planned = useRef<{ fan: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const path = useRef<SVGPathElement>(null);
  const float = useRef<Float | null>(null);
  const clip = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLDivElement>(null);
  const current = useRef('');
  const springs = useRef({ depth: { x: TAB_DEPTH, v: 0 }, top: { x: 300 - TAB_HEIGHT / 2, v: 0 }, bottom: { x: 300 + TAB_HEIGHT / 2, v: 0 } });
  const press = useRef<{ x: number; y: number; dragging: boolean; started?: Promise<void> } | null>(null);
  const ignored = useRef<boolean | null>(null);
  const hover = useRef(false);
  const frame = useRef(0);
  const target = useRef({ open: false, fan: false, layout });
  target.current = { open, fan: fan && !open, layout };

  /** Auf- und zugehen des Fächers, mit etwas Geduld in beide Richtungen. */
  const plan = (want: boolean) => {
    if (planned.current?.fan === want) return;
    clearTimeout(planned.current?.timer);
    planned.current = null;
    if (target.current.fan === want) return;
    const wait = setTimeout(
      () => {
        planned.current = null;
        if (want && (press.current || float.current || target.current.open)) return;
        setFan(want);
      },
      want ? FAN_WAIT : FAN_LEAVE,
    );
    planned.current = { fan: want, timer: wait };
  };
  const fold = () => {
    clearTimeout(planned.current?.timer);
    planned.current = null;
    target.current.fan = false;
    setFan(false);
  };
  const choose = (way: Who) => {
    fold();
    if (way === 'quick' && state?.quickInApp) return void app('quick.show');
    setWho(way);
    void app('chat.open');
  };

  useEffect(() => void app<Layout>('dock.layout').then(setLayout), []);
  useEvent('dock', setLayout);
  useEvent('dock.open', (d) => {
    setOpen(d.open);
    if (!d.open) setSettled(false);
    fold();
    if (d.open) setUnread(false);
  });
  // Kurzbefehl oder Menü: nochmal derselbe Weg schließt wieder
  useEvent('way', (d: { who: Who; toggle: boolean }) => {
    if (d.toggle && target.current.open && who === d.who) return void app('chat.close');
    setWho(d.who);
    void app('chat.open');
  });
  useEvent('chat.busy', (d) => setBusy(d.busy));
  useEvent('chat.message', (m) => m.role !== 'user' && !target.current.open && setUnread(true));
  useEvent('working', () => {
    setWorking(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setWorking(false), 3000);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (target.current.open) void app('chat.close');
      else fold();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  /* ---------- Bewegung ---------- */

  const paintFloat = () => {
    const f = float.current!;
    const width = window.innerWidth;
    const edge = f.target?.edge ?? (f.x.x < width / 2 ? 'left' : 'right');
    const d = drop(edge, width, edge === 'right' ? width - f.x.x : f.x.x, f.y.x, f.x.v, f.y.v);
    current.current = d;
    path.current?.setAttribute('d', d);
    if (clip.current) clip.current.style.clipPath = `path("${d}")`;
    if (panel.current) panel.current.style.visibility = 'hidden';
    if (figure.current) figure.current.style.transform = `translate(${f.x.x - 20}px, ${f.y.x - 20}px)`;
  };

  const paint = () => {
    if (float.current) return paintFloat();
    const { layout, open } = target.current;
    const s = springs.current;
    const width = window.innerWidth;
    const full = width - INSET * 2;
    // wie weit der Chat offen ist; Reiter und Fächer zählen noch als zu
    const p = clamp((s.depth.x - FAN_DEPTH) / (full - FAN_DEPTH), 0, 1);
    const bulge = clamp(s.depth.v * 0.04, -40, 40) + (hover.current && !open && !target.current.fan ? 3 : 0);
    const d = shape(layout.edge, width, s.depth.x, s.top.x, s.bottom.x, bulge);
    current.current = d;
    path.current?.setAttribute('d', d);
    if (clip.current) clip.current.style.clipPath = `path("${d}")`;
    if (panel.current) {
      const shown = clamp((p - 0.3) / 0.65, 0, 1);
      if (open && shown === 1) setSettled(true);
      panel.current.style.opacity = String(shown);
      panel.current.style.visibility = shown > 0 ? 'visible' : 'hidden';
      panel.current.style.transform = `translateX(${(layout.edge === 'right' ? 1 : -1) * (1 - shown) * 28}px)`;
      panel.current.style.filter = shown < 1 ? `blur(${(1 - shown) * 6}px)` : '';
    }
    if (figure.current) {
      // Eddie wandert vom Reiter in die Kopfzeile des Chats
      const t = p * p * (3 - 2 * p);
      const size = lerp(40, 28, t);
      const tabX = layout.edge === 'right' ? width - TAB_DEPTH / 2 : TAB_DEPTH / 2;
      const headX = layout.edge === 'right' ? width - full + 28 : 28;
      const cx = lerp(tabX, headX, t);
      const cy = lerp((s.top.x + s.bottom.x) / 2, INSET + 27, t);
      figure.current.style.transform = `translate(${cx - 20}px, ${cy - 20}px) scale(${size / 40})`;
    }
  };

  const animate = () => {
    cancelAnimationFrame(frame.current);
    let last = performance.now();
    const tick = (now: number) => {
      const { layout, open, fan } = target.current;
      const s = springs.current;
      const full = window.innerWidth - INSET * 2;
      const half = (fan ? FAN_HEIGHT : TAB_HEIGHT) / 2;
      const goal = open
        ? { depth: full, top: INSET, bottom: window.innerHeight - INSET }
        : { depth: fan ? FAN_DEPTH : TAB_DEPTH, top: layout.tab - half, bottom: layout.tab + half };
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      let rest = Math.min(now - last, 48) / 1000;
      last = now;
      while (rest > 0) {
        const dt = Math.min(rest, 1 / 240);
        rest -= dt;
        // auf: weich mit einem Hauch Überschwingen, die Höhe folgt der Tiefe; Fächer: flink; zu: schnell und ohne
        step(s.depth, goal.depth, open ? 150 : fan ? 320 : 260, open ? 19 : fan ? 28 : 32, dt);
        step(s.top, goal.top, open ? 90 : fan ? 320 : 220, open ? 16 : fan ? 28 : 30, dt);
        step(s.bottom, goal.bottom, open ? 90 : fan ? 320 : 220, open ? 16 : fan ? 28 : 30, dt);
      }
      let moving = false;
      for (const key of ['depth', 'top', 'bottom'] as const) {
        if (calm || (Math.abs(s[key].x - goal[key]) < 0.3 && Math.abs(s[key].v) < 6)) s[key] = { x: goal[key], v: 0 };
        else moving = true;
      }
      paint();
      if (moving) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  /* ---------- Unterwegs ---------- */

  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Ein unsichtbares Fenster zeichnet unter Umständen nicht: Dann geht es nach einem Augenblick trotzdem weiter.
  const painted = () =>
    new Promise<void>((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done()));
      setTimeout(done, 80);
    });

  const fly = () => {
    cancelAnimationFrame(frame.current);
    let last = performance.now();
    const tick = (now: number) => {
      const f = float.current;
      if (!f) return;
      let rest = Math.min(now - last, 48) / 1000;
      last = now;
      while (rest > 0) {
        const dt = Math.min(rest, 1 / 240);
        rest -= dt;
        if (f.phase === 'drag') {
          f.off.x *= Math.exp(-dt * 9);
          f.off.y *= Math.exp(-dt * 9);
          step(f.x, f.cursor.x + f.off.x, 900, 46, dt);
          step(f.y, f.cursor.y + f.off.y, 900, 46, dt);
        } else {
          step(f.x, f.target!.x, 150, 19, dt);
          step(f.y, f.target!.y, 150, 21, dt);
          // nicht durch die Kante hindurch
          const near = f.target!.edge === 'right' ? window.innerWidth - DROP + 5 : DROP - 5;
          if (f.target!.edge === 'right' ? f.x.x > near : f.x.x < near) f.x = { x: near, v: f.x.v * -0.2 };
        }
      }
      paintFloat();
      const t = f.target;
      if (f.phase === 'land' && t && (calm() || (Math.abs(f.x.x - t.x) < 0.8 && Math.abs(f.y.x - t.y) < 0.8 && Math.hypot(f.x.v, f.y.v) < 14))) return void land();
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  /** Vom Reiter ablösen: Das Fenster füllt jetzt den Bildschirm, der Tropfen liegt genau auf dem Reiter. */
  const liftOff = async (grab: { x: number; y: number }) => {
    const from = { x: window.innerWidth, edge: target.current.layout.edge, tab: target.current.layout.tab };
    const at = await app<{ x: number; y: number; width: number } | null>('dock.dragStart');
    if (!at) return;
    const centre = { x: from.edge === 'right' ? from.x - DROP : DROP, y: from.tab };
    const off = { x: centre.x - grab.x, y: centre.y - grab.y };
    float.current = { phase: 'drag', x: { x: at.x, v: 0 }, y: { x: at.y, v: 0 }, cursor: { x: at.x - off.x, y: at.y - off.y }, off, width: at.width };
    cancelAnimationFrame(frame.current);
    paintFloat();
    await painted();
    paintFloat();
    await app('dock.shown');
    fly();
  };

  /** Angekommen: Fenster wieder klein an die Kante. */
  const land = async () => {
    const next = await app<Layout>('dock.landed');
    float.current = null;
    target.current = { open: false, fan: false, layout: next };
    springs.current = { depth: { x: TAB_DEPTH, v: 0 }, top: { x: next.tab - TAB_HEIGHT / 2, v: 0 }, bottom: { x: next.tab + TAB_HEIGHT / 2, v: 0 } };
    setLayout(next);
    await painted();
    paint();
    await app('dock.shown');
  };

  useLayoutEffect(() => {
    if (float.current) return;
    paint();
    animate();
    return () => cancelAnimationFrame(frame.current);
  }, [open, fan, layout]);

  /* ---------- Klicks durchlassen, wo nichts von Eddie ist ---------- */

  const pass = (ignore: boolean) => {
    if (ignored.current === ignore) return;
    ignored.current = ignore;
    void app('dock.ignore', { ignore });
  };

  useEffect(() => {
    const context = document.createElement('canvas').getContext('2d')!;
    const move = (x: number, y: number) => {
      const hit = (d: string) => !!d && context.isPointInPath(new Path2D(d), x, y);
      const inside = !!press.current || hit(current.current);
      pass(!inside);
      if (!press.current && !float.current && !target.current.open) plan(inside);
      if (hover.current !== inside) {
        hover.current = inside;
        document.body.classList.toggle('over', inside);
        paint();
      }
    };
    const leave = (e?: MouseEvent) => {
      if (press.current) return;
      // von hier in die eingebettete Seite ist der Zeiger noch in der Form
      if (e && context.isPointInPath(new Path2D(current.current), e.clientX, e.clientY)) return;
      plan(false);
      hover.current = false;
      document.body.classList.remove('over');
      pass(true);
      paint();
    };
    // solange das Fenster Klicks durchlässt, meldet der Hauptprozess den Zeiger
    const polled = window.eddie.on((name, at) => name === 'pointer' && (at ? move(at.x, at.y) : leave()));
    const moved = (e: MouseEvent) => move(e.clientX, e.clientY);
    addEventListener('mousemove', moved);
    document.documentElement.addEventListener('mouseleave', leave);
    return () => {
      polled();
      removeEventListener('mousemove', moved);
      document.documentElement.removeEventListener('mouseleave', leave);
    };
  }, []);

  /* ---------- Reiter: tippen öffnet, ziehen versetzt ---------- */

  // am Fenster gelauscht: Beim Ablösen ändert sich die Fenstergröße, und der Zug geht weiter
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = press.current;
      if (!p) return;
      if (!p.dragging) {
        if (target.current.open || float.current || Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 5) return;
        p.dragging = true;
        document.body.classList.add('dragging');
        fold();
        p.started = liftOff({ x: e.clientX, y: e.clientY });
      } else if (float.current?.phase === 'drag') {
        float.current.cursor = { x: e.clientX, y: e.clientY };
      }
    };
    const up = async (e: PointerEvent) => {
      const p = press.current;
      press.current = null;
      document.body.classList.remove('dragging');
      if (!p) return;
      // mit offenem Fächer steht „Eddie“ unter der Maus, sonst geht der zuletzt benutzte Weg auf
      if (!p.dragging) return void (e.type === 'pointerup' && (target.current.fan ? choose('eddie') : void app('chat.toggle')));
      const released = { x: e.clientX, y: e.clientY, width: window.innerWidth };
      await p.started;
      const f = float.current;
      if (!f) return;
      // wo losgelassen wurde, zählt, auch wenn eine letzte Mausbewegung unterging
      if (e.type === 'pointerup' && released.width === f.width) f.cursor = { x: released.x, y: released.y };
      // wohin die Maus zeigt, samt dem Schwung eines Wurfs
      const to = await app<{ edge: Edge; x: number; y: number } | null>('dock.drop', { x: f.cursor.x + f.x.v * 0.12, y: f.cursor.y + f.y.v * 0.12 });
      if (!to) return;
      f.target = to;
      f.phase = 'land';
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    return () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
    };
  }, []);

  /** Loslassen ohne Ziehen öffnet den Chat. */
  const tab = {
    onPointerDown(e: React.PointerEvent) {
      if (e.button !== 0 || float.current) return;
      press.current = { x: e.clientX, y: e.clientY, dragging: false };
    },
    onContextMenu: () => void app('app.open'),
  };

  const mood: Mood = state && state.connection !== 'online' ? 'asleep' : busy || working ? 'thinking' : 'idle';
  const count = approvals.length;

  return (
    <div className={`liquid ${layout.edge} ${open ? 'open' : ''}`}>
      <svg className="liquid-shape">
        <path ref={path} {...tab} />
      </svg>
      <div className="liquid-clip" ref={clip}>
        <div className="liquid-panel" ref={panel} style={{ top: INSET, bottom: INSET, width: `calc(100% - ${INSET * 2}px)` }}>
          <ChatPanel shown={open && settled} />
        </div>
        <div className={`fan ${fan && !open ? 'shown' : ''}`} style={{ top: layout.tab - FAN_HEIGHT / 2, height: FAN_HEIGHT, width: FAN_DEPTH }} role="menu" aria-label="Womit?">
          <button type="button" role="menuitem" className="fan-way" title="Strg+Alt+C" onClick={() => choose('local')}>
            <span>Claude Code</span>
            <i className="fan-icon code">
              <Icon name="terminal" />
            </i>
          </button>
          <button type="button" role="menuitem" className="fan-way middle" title="Strg+Alt+A" onClick={() => choose('eddie')}>
            <span>Eddie</span>
            <i className="fan-icon" />
          </button>
          <button type="button" role="menuitem" className="fan-way" title="Strg+Alt+F" onClick={() => choose('quick')}>
            <span>Fragen</span>
            <i className="fan-icon ask">
              <Icon name="ask" />
            </i>
          </button>
        </div>
      </div>
      <div className="liquid-figure" ref={figure}>
        <button
          aria-label={open ? 'Chat schließen' : count ? `Eddie, ${count} Rückfragen` : 'Eddie öffnen'}
          {...tab}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), target.current.fan ? choose('eddie') : void app('chat.toggle'));
          }}
        >
          <Eddie size={40} mood={mood} />
        </button>
        {!open && count > 0 && <span className="dock-badge ob-num">{count}</span>}
        {!open && count === 0 && unread && <span className="dock-dot" />}
      </div>
    </div>
  );
}
