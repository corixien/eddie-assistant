/**
 * Der Dock an der Bildschirmkante. Reiter und Chat sind eine einzige Form, die aus der Kante wächst:
 * Federn bewegen Tiefe, Ober- und Unterkante, und die Geschwindigkeit wölbt die Vorderseite.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { app, useApprovals, useAppState, useEvent } from './api.ts';
import { ChatPanel } from './popups.tsx';
import { Eddie, type Mood } from './ui.tsx';

const TAB_DEPTH = 58;
const TAB_HEIGHT = 92;
const INSET = 26;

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

export function Dock() {
  const approvals = useApprovals();
  const state = useAppState();
  const [layout, setLayout] = useState<Layout>({ edge: 'right', tab: 300 });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState(false);
  const [unread, setUnread] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const path = useRef<SVGPathElement>(null);
  const clip = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLDivElement>(null);
  const grip = useRef<SVGPathElement>(null);
  const current = useRef('');
  const springs = useRef({ depth: { x: TAB_DEPTH, v: 0 }, top: { x: 300 - TAB_HEIGHT / 2, v: 0 }, bottom: { x: 300 + TAB_HEIGHT / 2, v: 0 } });
  const press = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const ignored = useRef<boolean | null>(null);
  const hover = useRef(false);
  const frame = useRef(0);
  const target = useRef({ open: false, layout });
  target.current = { open, layout };

  useEffect(() => void app<Layout>('dock.layout').then(setLayout), []);
  useEvent('dock', setLayout);
  useEvent('dock.open', (d) => {
    setOpen(d.open);
    if (d.open) setUnread(false);
  });
  useEvent('chat.busy', (d) => setBusy(d.busy));
  useEvent('chat.message', (m) => m.role !== 'user' && !target.current.open && setUnread(true));
  useEvent('working', () => {
    setWorking(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setWorking(false), 3000);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && target.current.open && void app('chat.close');
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  /* ---------- Bewegung ---------- */

  const paint = () => {
    const { layout, open } = target.current;
    const s = springs.current;
    const width = window.innerWidth;
    const full = width - INSET * 2;
    const p = clamp((s.depth.x - TAB_DEPTH) / (full - TAB_DEPTH), 0, 1);
    const bulge = clamp(s.depth.v * 0.04, -40, 40) + (hover.current && !open ? 3 : 0);
    const d = shape(layout.edge, width, s.depth.x, s.top.x, s.bottom.x, bulge);
    current.current = d;
    path.current?.setAttribute('d', d);
    if (clip.current) clip.current.style.clipPath = `path("${d}")`;
    if (panel.current) {
      const shown = clamp((p - 0.45) / 0.5, 0, 1);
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
    if (grip.current) {
      const edge = (u: number) => (layout.edge === 'right' ? width - u : u);
      const mid = (s.top.x + s.bottom.x) / 2;
      grip.current.setAttribute('d', `M ${edge(TAB_DEPTH + 5)} ${mid - 15} Q ${edge(TAB_DEPTH + 11)} ${mid} ${edge(TAB_DEPTH + 5)} ${mid + 15}`);
      grip.current.style.opacity = String(clamp(1 - p * 6, 0, 1));
    }
  };

  const animate = () => {
    cancelAnimationFrame(frame.current);
    let last = performance.now();
    const tick = (now: number) => {
      const { layout, open } = target.current;
      const s = springs.current;
      const full = window.innerWidth - INSET * 2;
      const goal = open
        ? { depth: full, top: INSET, bottom: window.innerHeight - INSET }
        : { depth: TAB_DEPTH, top: layout.tab - TAB_HEIGHT / 2, bottom: layout.tab + TAB_HEIGHT / 2 };
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      let rest = Math.min(now - last, 48) / 1000;
      last = now;
      while (rest > 0) {
        const dt = Math.min(rest, 1 / 240);
        rest -= dt;
        // auf: weich mit einem Hauch Überschwingen, die Höhe folgt der Tiefe; zu: schnell und ohne
        step(s.depth, goal.depth, open ? 150 : 260, open ? 19 : 32, dt);
        step(s.top, goal.top, open ? 90 : 220, open ? 16 : 30, dt);
        step(s.bottom, goal.bottom, open ? 90 : 220, open ? 16 : 30, dt);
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

  useLayoutEffect(() => {
    paint();
    animate();
    return () => cancelAnimationFrame(frame.current);
  }, [open, layout]);

  /* ---------- Klicks durchlassen, wo nichts von Eddie ist ---------- */

  const pass = (ignore: boolean) => {
    if (ignored.current === ignore) return;
    ignored.current = ignore;
    void app('dock.ignore', { ignore });
  };

  useEffect(() => {
    const context = document.createElement('canvas').getContext('2d')!;
    const move = (e: MouseEvent) => {
      const inside = !!press.current || context.isPointInPath(new Path2D(current.current), e.clientX, e.clientY);
      pass(!inside);
      if (hover.current !== inside) {
        hover.current = inside;
        document.body.classList.toggle('over', inside);
        paint();
      }
    };
    const leave = () => {
      if (press.current) return;
      hover.current = false;
      document.body.classList.remove('over');
      pass(true);
      paint();
    };
    addEventListener('mousemove', move);
    document.documentElement.addEventListener('mouseleave', leave);
    return () => {
      removeEventListener('mousemove', move);
      document.documentElement.removeEventListener('mouseleave', leave);
    };
  }, []);

  /* ---------- Reiter: tippen öffnet, ziehen verschiebt ---------- */

  const tab = {
    onPointerDown(e: React.PointerEvent) {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      press.current = { x: e.screenX, y: e.screenY, dragging: false };
    },
    onPointerMove(e: React.PointerEvent) {
      const p = press.current;
      if (p && !p.dragging && !target.current.open && Math.hypot(e.screenX - p.x, e.screenY - p.y) > 5) {
        p.dragging = true;
        document.body.classList.add('dragging');
        void app('dock.dragStart');
      }
    },
    onPointerUp() {
      const p = press.current;
      press.current = null;
      document.body.classList.remove('dragging');
      if (!p) return;
      if (p.dragging) void app('dock.drop');
      else void app('chat.toggle');
    },
    onContextMenu: () => void app('app.open'),
  };

  const mood: Mood = state && state.connection !== 'online' ? 'asleep' : busy || working ? 'thinking' : 'idle';
  const count = approvals.length;

  return (
    <div className={`liquid ${layout.edge} ${open ? 'open' : ''}`}>
      <svg className="liquid-shape">
        <path ref={path} {...tab} />
        <path ref={grip} className="grip" />
      </svg>
      <div className="liquid-clip" ref={clip}>
        <div className="liquid-panel" ref={panel} style={{ top: INSET, bottom: INSET, width: `calc(100% - ${INSET * 2}px)` }}>
          <ChatPanel />
        </div>
      </div>
      <div className="liquid-figure" ref={figure}>
        <button
          aria-label={open ? 'Chat schließen' : count ? `Eddie, ${count} Rückfragen` : 'Eddie öffnen'}
          {...tab}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), void app('chat.toggle'));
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
