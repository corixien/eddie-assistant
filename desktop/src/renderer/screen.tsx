/**
 * Remote Control: den Server oder einen verbundenen PC ansehen und bedienen, dazu die Befehlszeile des Servers.
 * Am Handy wahlweise als Trackpad (Wischen bewegt den Zeiger, mit Nachgleiten) oder direkt (Tippen klickt dort).
 * Zwei Finger: Rechtsklick, Scrollen, Vergrößern. Halten und ziehen: ziehen. Drei Finger: Tastatur.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { app, call, errorText, onPhone, useAppState, useEvent, useServer } from './api.ts';
import type { Status } from '../../../shared/protocol.ts';
import type { Frame, InputResult, ScreenInput } from '../../../shared/screen.ts';
import { bounded, clamp, glide, NO_ZOOM, pinched, useFullscreen, useKeyboard, useSize, velocity, type Zoom } from './input.ts';
import { PcCard, ServerRemote, Toggle } from './devices.tsx';
import { Empty, IconButton } from './ui.tsx';

interface Target {
  id: string;
  name: string;
}

/** Tasten der Leiste: für alles, was eine Handytastatur nicht hat. */
const KEYS: [string, string][] = [
  ['Esc', 'esc'], ['Tab', 'tab'], ['⏎', 'enter'], ['⌫', 'backspace'], ['Entf', 'delete'],
  ['Strg+C', 'ctrl+c'], ['Strg+V', 'ctrl+v'], ['Strg+A', 'ctrl+a'], ['Alt+Tab', 'alt+tab'], ['Win', 'win'],
  ['←', 'left'], ['↑', 'up'], ['↓', 'down'], ['→', 'right'],
];
const NAMED: Record<string, string> = {
  Enter: 'enter', Tab: 'tab', Escape: 'esc', Backspace: 'backspace', Delete: 'delete', Insert: 'insert', Home: 'home', End: 'end',
  PageUp: 'pageup', PageDown: 'pagedown', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
};

export function RemoteView() {
  const [tab, setTab] = useState<'screen' | 'terminal'>('screen');
  return (
    <div className="remote-view">
      <header className="view-head">
        <h1>Remote Control</h1>
        <div className="seg" role="tablist" aria-label="Bereich">
          <button role="tab" aria-selected={tab === 'screen'} onClick={() => setTab('screen')}>
            Bildschirm
          </button>
          <button role="tab" aria-selected={tab === 'terminal'} onClick={() => setTab('terminal')}>
            Befehlszeile
          </button>
        </div>
      </header>
      {tab === 'screen' ? <ScreenView /> : <Terminal />}
    </div>
  );
}

/** Warum gerade kein Bildschirm zu sehen ist, und die Schalter dazu. */
function NoScreen() {
  const state = useAppState();
  const status = useServer<Status>('status.get', undefined, ['devices']);
  if (!state) return null;
  const here = !onPhone() && state.mode === 'local';
  const others = status.data?.devices.filter((d) => d.kind === 'pc' && d.online && d.name !== state.deviceName) ?? [];
  return (
    <div className="column">
      <Empty title={here ? 'Du sitzt am Server' : 'Gerade kein Bildschirm erreichbar'}>
        {here
          ? 'Vom Handy oder einem anderen PC aus siehst und bedienst du diesen PC hier. Dafür muss die Fernsteuerung eingeschaltet sein.'
          : 'Der Rechner muss an sein, die Eddie-App darauf laufen und die Fernsteuerung eingeschaltet sein.'}
      </Empty>
      <section className="ob-card form">
        <ServerRemote />
        {here && <Toggle label="Fernsteuerung dieses PCs" checked={state.allowRemote} onChange={(v) => void app('set', { allowRemote: v })} />}
      </section>
      {others.map((d) => (
        <PcCard key={d.id} id={d.id} name={d.name} />
      ))}
    </div>
  );
}

function Terminal() {
  const [command, setCommand] = useState('');
  const [output, setOutput] = useState('');
  const [cwd, setCwd] = useState('');
  const [running, setRunning] = useState<number | null>(null);
  const history = useRef<string[]>([]);
  const position = useRef(0);
  const box = useRef<HTMLPreElement>(null);
  useEvent('terminal.data', (d) => {
    setOutput((o) => (o + d.data).slice(-60_000));
    if (d.exit !== undefined) {
      setRunning(null);
      setCwd(d.cwd);
    }
  });
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [output]);

  return (
    <div className="console">
      <pre className="terminal" ref={box}>
        {output || 'Befehle laufen auf dem Server.'}
      </pre>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!command.trim() || running) return;
          history.current.push(command);
          position.current = history.current.length;
          setOutput((o) => `${o}> ${command}\n`);
          call<{ id: number }>('terminal.run', { command, cwd: cwd || undefined }).then(
            (r) => setRunning(r.id),
            (f) => setOutput((o) => `${o}${errorText(f)}\n`),
          );
          setCommand('');
        }}
      >
        <span className="cwd ob-muted" title={cwd}>
          {cwd ? cwd.split(/[\\/]/).pop() || cwd : '~'}
        </span>
        <input
          className="ob-input grow mono"
          value={command}
          placeholder="Befehl"
          aria-label="Befehl"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              position.current = Math.max(0, Math.min(history.current.length, position.current + (e.key === 'ArrowUp' ? -1 : 1)));
              setCommand(history.current[position.current] ?? '');
            }
          }}
        />
        {running ? (
          <button type="button" className="ob-btn" data-variant="danger" onClick={() => void call('terminal.kill', { id: running })}>
            Abbrechen
          </button>
        ) : (
          <button className="ob-btn" disabled={!command.trim()}>
            Ausführen
          </button>
        )}
      </form>
    </div>
  );
}

interface Point {
  fx: number;
  fy: number;
}

interface Gesture {
  x: number;
  y: number;
  t: number;
  /** wie viele Finger es höchstens waren */
  count: number;
  kind: 'none' | 'move' | 'drag' | 'scroll' | 'zoom';
  /** lange gehalten, bzw. gleich nach einem Tipp wieder aufgesetzt: dann wird gezogen */
  held: boolean;
  again: boolean;
  trail: { x: number; y: number; t: number }[];
  hold?: ReturnType<typeof setTimeout>;
  two?: { dist: number; mid: { x: number; y: number }; zoom: Zoom };
  mouse: boolean;
}

/** Je schneller der Finger, desto weiter springt der Zeiger. */
const gain = (speed: number) => clamp(0.8 + speed * 1.3, 0.8, 3.2);

function ScreenView() {
  const targets = useServer<Target[]>('screen.targets');
  const [chosen, setChosen] = useState<string | null>(null);
  const target = targets.data?.find((t) => t.id === chosen)?.id ?? targets.data?.[0]?.id ?? null;
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM);
  const [cursor, setCursor] = useState<Point>({ fx: 0.5, fy: 0.5 });
  const touch = matchMedia('(pointer: coarse)').matches;
  const [mode, setMode] = useState<'trackpad' | 'direct'>(() => (localStorage.getItem('eddie.remote') === 'direct' ? 'direct' : 'trackpad'));
  const [keysOpen, setKeysOpen] = useState(!touch);
  const [hint, setHint] = useState(touch && !localStorage.getItem('eddie.remote.hint'));
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);
  const tap = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopGlide = useRef<() => void>(() => {});
  const where = useRef<Point>({ fx: 0.5, fy: 0.5 });
  const moved = useRef(0);
  const auto = useRef(false);
  const full = useFullscreen(root);
  const size = useSize(stage, `${target} ${!!frame?.data}`);

  // die Liste ändert sich, wenn ein PC dazukommt oder geht
  useEffect(() => {
    const timer = setInterval(() => void targets.reload(), 8000);
    return () => clearInterval(timer);
  }, [targets.reload]);

  const place = (p: Point) => {
    where.current = p;
    setCursor(p);
  };

  // Ein Aufruf wartet immer auf die nächste Änderung
  useEffect(() => {
    if (!target) return;
    let over = false;
    let hash = '';
    setFrame(null);
    setError(null);
    setZoom(NO_ZOOM);
    void (async () => {
      while (!over) {
        if (document.hidden) {
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
        try {
          const max = clamp((stage.current?.clientWidth || 1200) * Math.max(devicePixelRatio, 1.5), 960, 1920);
          const next = await call<Frame>('screen.frame', { target, max, known: hash, wait: 8000 });
          if (over) return;
          const unchanged = next.hash === hash;
          hash = next.hash;
          setFrame((old) => (next.same ? { ...next, data: old?.data ?? null } : next));
          // der Zeiger drüben zählt, sobald man selbst gerade nichts bewegt
          if (next.cursor && !fingers.current.size && Date.now() - moved.current > 900) place(next.cursor);
          setError(null);
          if (unchanged) await new Promise((r) => setTimeout(r, 150));
        } catch (e) {
          if (over) return;
          setError(errorText(e));
          hash = '';
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    })();
    return () => {
      over = true;
    };
  }, [target]);

  /* ---------- Eingaben: der Reihe nach; Bewegen und Scrollen werden zusammengefasst ---------- */

  const run = useCallback((job: () => Promise<unknown>) => {
    queue.current = queue.current.then(job).catch((e) => setError(errorText(e)));
  }, []);
  const pendingMove = useRef<Point | null>(null);
  const pendingScroll = useRef<{ amount: number; across: number } | null>(null);

  const send = useCallback(
    (input: ScreenInput) => {
      if (!target) return;
      pendingMove.current = null;
      pendingScroll.current = null;
      moved.current = Date.now();
      run(() => call('screen.input', { target, ...input }));
    },
    [target],
  );

  const moveTo = (p: Point) => {
    moved.current = Date.now();
    if (pendingMove.current) return void Object.assign(pendingMove.current, p);
    const next = { ...p };
    pendingMove.current = next;
    run(async () => {
      if (pendingMove.current === next) pendingMove.current = null;
      await call('screen.input', { target, a: 'move', ...next });
    });
  };

  const scrollBy = (amount: number, across: number, at: Point) => {
    moved.current = Date.now();
    if (pendingScroll.current) {
      pendingScroll.current.amount += amount;
      pendingScroll.current.across += across;
      return;
    }
    const next = { amount, across };
    pendingScroll.current = next;
    run(async () => {
      if (pendingScroll.current === next) pendingScroll.current = null;
      if (Math.abs(next.amount) >= 0.01 || Math.abs(next.across) >= 0.01) await call('screen.input', { target, a: 'scroll', ...next, ...at });
    });
  };

  /** Ein Klick; steht der Cursor danach in einem Textfeld, kommt am Handy die Tastatur. */
  const click = (a: 'click' | 'double_click' | 'up', at: Point, byTouch: boolean) => {
    pendingMove.current = null;
    moved.current = Date.now();
    run(async () => {
      const result = await call<InputResult>('screen.input', { target, a, ...at });
      if (!byTouch || a === 'double_click') return;
      if (result?.typing) {
        auto.current = true;
        keyboard.show();
      } else if (auto.current) {
        auto.current = false;
        keyboard.hide();
      }
    });
  };

  const keyboard = useKeyboard({
    edit(remove, text) {
      for (let i = 0; i < remove; i++) send({ a: 'key', key: 'backspace' });
      if (text) send({ a: 'type', text });
    },
    key: (name) => send({ a: 'key', key: name }),
    named(e) {
      const combo = (e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState('AltGraph');
      const name = NAMED[e.key] ?? (/^F\d\d?$/.test(e.key) ? e.key.toLowerCase() : combo && /^[a-z0-9]$/i.test(e.key) ? e.key.toLowerCase() : null);
      if (!name) return null;
      return [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'win', name].filter(Boolean).join('+');
    },
  });

  /* ---------- Wo das Bild liegt ---------- */

  const ratio = frame ? frame.width / frame.height : 16 / 9;
  const width = Math.min(size.width, size.height * ratio);
  const height = width / ratio;
  const left = (size.width - width) / 2;
  const top = (size.height - height) / 2;

  /** Stelle auf dem fernen Bildschirm als Anteil (auch vergrößert). */
  const at = (x: number, y: number): Point => {
    const r = picture.current!.getBoundingClientRect();
    return { fx: clamp((x - r.left) / r.width, 0, 1), fy: clamp((y - r.top) / r.height, 0, 1) };
  };

  /** Trackpad: den Zeiger um einen Fingerweg weiterschieben; vergrößert bleibt er im Blick. */
  const view = useRef(zoom);
  view.current = zoom;
  const nudge = (dx: number, dy: number, speed: number) => {
    const z = view.current;
    const g = gain(speed);
    const next = { fx: clamp(where.current.fx + (dx * g) / (width * z.k), 0, 1), fy: clamp(where.current.fy + (dy * g) / (height * z.k), 0, 1) };
    place(next);
    moveTo(next);
    if (z.k <= 1) return;
    const margin = 48;
    const sx = z.x + z.k * (left + next.fx * width);
    const sy = z.y + z.k * (top + next.fy * height);
    const follow = bounded({ k: z.k, x: z.x + Math.max(0, margin - sx) - Math.max(0, sx - size.width + margin), y: z.y + Math.max(0, margin - sy) - Math.max(0, sy - size.height + margin) }, size.width, size.height);
    view.current = follow;
    setZoom(follow);
  };

  const midpoint = () => {
    const [a, b] = [...fingers.current.values()];
    return { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y), mid: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 } };
  };

  const down = (e: React.PointerEvent) => {
    if (!frame?.data) return;
    const mouse = e.pointerType === 'mouse';
    // mit der Maus oder im Modus „Direkt“ zählt nur das Bild, als Trackpad die ganze Fläche
    if ((mouse || mode === 'direct') && !picture.current?.contains(e.target as Node)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    stopGlide.current();
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mouse && e.button === 2) return;
    const g = gesture.current;
    if (g) {
      clearTimeout(g.hold);
      g.count = Math.max(g.count, fingers.current.size);
      if (fingers.current.size === 2) g.two = { ...midpoint(), zoom };
      return;
    }
    const next: Gesture = { x: e.clientX, y: e.clientY, t: Date.now(), count: 1, kind: 'none', held: false, again: false, trail: [], mouse };
    if (tap.current) {
      clearTimeout(tap.current);
      tap.current = null;
      next.again = true;
    }
    if (!mouse) {
      next.hold = setTimeout(() => {
        next.held = true;
        navigator.vibrate?.(20);
      }, 450);
    }
    gesture.current = next;
  };

  const hovered = useRef(0);
  const move = (e: React.PointerEvent) => {
    const last = fingers.current.get(e.pointerId);
    if (!last) {
      // mit der Maus darüberfahren öffnet drüben Menüs
      if (e.pointerType === 'mouse' && frame?.data && picture.current?.contains(e.target as Node) && Date.now() - hovered.current > 80) {
        hovered.current = Date.now();
        const p = at(e.clientX, e.clientY);
        place(p);
        moveTo(p);
      }
      return;
    }
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    const t = performance.now();

    if (g.count >= 2) {
      if (fingers.current.size < 2 || !g.two) return;
      const now = midpoint();
      if (g.kind === 'none') {
        const apart = Math.abs(now.dist - g.two.dist);
        const along = Math.hypot(now.mid.x - g.two.mid.x, now.mid.y - g.two.mid.y);
        if (apart > 18 && apart > along * 1.2) g.kind = 'zoom';
        else if (along > 8) g.kind = 'scroll';
      }
      if (g.kind === 'zoom') setZoom(pinched(g.two.zoom, g.two.mid, now.mid, now.dist / g.two.dist, stage.current!.getBoundingClientRect()));
      if (g.kind === 'scroll') {
        const previous = g.trail.at(-1) ?? { x: g.two.mid.x, y: g.two.mid.y };
        scrollBy((previous.y - now.mid.y) / 40, (previous.x - now.mid.x) / 40, where.current);
        g.trail = [...g.trail.slice(-8), { ...now.mid, t }];
      }
      return;
    }

    if (g.kind === 'none') {
      if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < (g.mouse ? 4 : 7)) return;
      clearTimeout(g.hold);
      if (g.mouse || g.held || g.again) {
        g.kind = 'drag';
        const from = g.mouse || mode === 'direct' ? at(g.x, g.y) : where.current;
        place(from);
        send({ a: 'down', ...from });
      } else g.kind = mode === 'trackpad' ? 'move' : 'scroll';
    }
    const step = { x: e.clientX - last.x, y: e.clientY - last.y };
    const since = Math.max(t - (g.trail.at(-1)?.t ?? t - 16), 4);
    g.trail = [...g.trail.slice(-8), { x: e.clientX, y: e.clientY, t }];
    if (g.kind === 'scroll') scrollBy(-step.y / 40, -step.x / 40, at(g.x, g.y));
    else if (mode === 'trackpad' && !g.mouse) nudge(step.x, step.y, Math.hypot(step.x, step.y) / since);
    else {
      const p = at(e.clientX, e.clientY);
      place(p);
      moveTo(p);
    }
  };

  const up = (e: React.PointerEvent) => {
    if (!fingers.current.delete(e.pointerId)) return;
    if (e.pointerType === 'mouse' && e.button === 2) {
      send({ a: 'right_click', ...at(e.clientX, e.clientY) });
      return keyboard.props.ref.current?.focus();
    }
    const g = gesture.current;
    if (!g || fingers.current.size) return;
    gesture.current = null;
    clearTimeout(g.hold);
    const cancelled = e.type === 'pointercancel';
    const quick = Date.now() - g.t < 350;
    const spot = g.mouse || mode === 'direct' ? at(e.clientX, e.clientY) : where.current;

    if (g.kind === 'drag') click('up', spot, !g.mouse);
    else if (cancelled) return;
    else if (g.count >= 3) {
      if (g.kind === 'none' && quick) keyboard.open ? keyboard.hide() : keyboard.show();
    } else if (g.count === 2) {
      if (g.kind === 'none' && quick) send({ a: 'right_click', ...(mode === 'direct' ? at(g.x, g.y) : where.current) });
      else if (g.kind === 'scroll') {
        const { vx, vy } = velocity(g.trail);
        const still = where.current;
        stopGlide.current = glide(vx, vy, (dx, dy) => scrollBy(-dy / 40, -dx / 40, still));
      }
    } else if (g.kind === 'move' || g.kind === 'scroll') {
      const { vx, vy } = velocity(g.trail);
      const start = at(g.x, g.y);
      // der Zeiger gleitet nach, wenn man ihn anschubst
      stopGlide.current = glide(vx, vy, g.kind === 'move' ? (dx, dy) => nudge(dx, dy, Math.hypot(vx, vy)) : (dx, dy) => scrollBy(-dy / 40, -dx / 40, start));
    } else if (g.mouse) {
      click('click', spot, false);
    } else {
      if (mode === 'direct') place(spot);
      if (g.held) send({ a: 'right_click', ...spot });
      else if (g.again) click('double_click', spot, true);
      // kurz warten: folgt sofort ein zweiter Finger, wird daraus Doppelklick oder Ziehen
      else tap.current = setTimeout(() => ((tap.current = null), click('click', spot, true)), 180);
    }
    if (g.mouse) keyboard.props.ref.current?.focus({ preventScroll: true });
  };

  // der Hinweis erklärt die Gesten einmal und geht dann von selbst
  const shown = hint && !!frame?.data;
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(dismissHint, 9000);
    return () => clearTimeout(timer);
  }, [shown]);

  const choose = (next: 'trackpad' | 'direct') => {
    localStorage.setItem('eddie.remote', next);
    setMode(next);
  };
  const dismissHint = () => {
    localStorage.setItem('eddie.remote.hint', '1');
    setHint(false);
  };

  if (targets.error) return <Empty title="Nicht erreichbar">{targets.error}</Empty>;
  if (targets.data && !target) return <NoScreen />;

  return (
    <div className={`remote ${full.full ? 'full' : ''}`} ref={root}>
      <div className="toolbar">
        {(!full.full || (targets.data?.length ?? 0) > 1) && (
          <div className="seg" role="radiogroup" aria-label="Welcher Bildschirm">
            {targets.data?.map((t) => (
              <button key={t.id} role="radio" aria-checked={t.id === target} aria-selected={t.id === target} onClick={() => setChosen(t.id)}>
                {t.name}
              </button>
            ))}
          </div>
        )}
        <span className="grow" />
        {zoom.k > 1 && (
          <button className="ob-btn" data-size="sm" onClick={() => setZoom(NO_ZOOM)}>
            {zoom.k.toFixed(1)}×
          </button>
        )}
        {touch && (
          <div className="seg" role="radiogroup" aria-label="Eingabe">
            <button role="radio" aria-checked={mode === 'trackpad'} aria-selected={mode === 'trackpad'} title="Der ganze Schirm ist ein Trackpad" onClick={() => choose('trackpad')}>
              Trackpad
            </button>
            <button role="radio" aria-checked={mode === 'direct'} aria-selected={mode === 'direct'} title="Klick dort, wo du tippst" onClick={() => choose('direct')}>
              Direkt
            </button>
          </div>
        )}
        <IconButton icon="keyboard" label="Tastatur" pressed={keyboard.open} onClick={() => ((auto.current = false), keyboard.open ? keyboard.hide() : keyboard.show())} />
        <IconButton icon="panel" label="Sondertasten" pressed={keysOpen} onClick={() => setKeysOpen(!keysOpen)} />
        {full.full && onPhone() && <IconButton icon="refresh" label={full.landscape ? 'Hochkant' : 'Quer'} onClick={() => full.set(true, !full.landscape)} />}
        <IconButton icon={full.full ? 'shrink' : 'expand'} label={full.full ? 'Vollbild beenden' : 'Vollbild'} onClick={() => full.set(!full.full, ratio > 1)} />
      </div>
      {error && <p className="note danger">{error}</p>}
      <div className={`remote-stage ${mode}`} ref={stage} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()} onWheel={(e) => frame?.data && scrollBy(e.deltaY / 100, e.deltaX / 100, at(e.clientX, e.clientY))}>
        {frame?.data ? (
          <div className="remote-zoom" style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.k})`, '--k': zoom.k } as React.CSSProperties}>
            <div className="remote-picture" ref={picture} style={{ left, top, width, height }}>
              <img src={`data:image/jpeg;base64,${frame.data}`} alt="Ferner Bildschirm" draggable={false} />
              {cursor.fx >= 0 && cursor.fx <= 1 && cursor.fy >= 0 && cursor.fy <= 1 && (
                <svg className="remote-cursor" style={{ left: `${cursor.fx * 100}%`, top: `${cursor.fy * 100}%` }} viewBox="0 0 16 22" aria-hidden="true">
                  <path d="M1 1v17l4.3-4 2.7 6.5 3-1.3-2.7-6.2H14z" />
                </svg>
              )}
            </div>
          </div>
        ) : (
          <p className="ob-muted screen-wait">{error ? '' : 'Bild wird geholt …'}</p>
        )}
        {hint && frame?.data && (
          <button className="ob-btn remote-hint" data-size="sm" onPointerDown={(e) => e.stopPropagation()} onClick={dismissHint}>
            {mode === 'trackpad' ? 'Wischen bewegt den Zeiger, Tippen klickt. ' : 'Tippen klickt an dieser Stelle. '}
            Zwei Finger: Rechtsklick und Scrollen. Halten und ziehen: ziehen. ✕
          </button>
        )}
        <textarea {...keyboard.props} aria-label="Eingabe an den fernen Rechner" />
      </div>
      {keysOpen && (
        <div className="remote-keys" role="toolbar" aria-label="Sondertasten">
          {KEYS.map(([label, key]) => (
            <button key={key} className="ob-btn" data-size="sm" onPointerDown={(e) => e.preventDefault()} onClick={() => send({ a: 'key', key })}>
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
