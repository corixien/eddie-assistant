/**
 * Remote Control: den Server oder einen verbundenen PC ansehen und bedienen, dazu die Befehlszeile des Servers.
 * Maus: klicken, rechtsklicken, ziehen, scrollen. Finger: tippen, lange tippen (Rechtsklick),
 * wischen (scrollen), mit zwei Fingern vergrößern.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { app, call, errorText, onPhone, useAppState, useEvent, useServer } from './api.ts';
import type { Status } from '../../../shared/protocol.ts';
import type { Frame, ScreenInput } from '../../../shared/screen.ts';
import { PcCard, ServerRemote, Toggle } from './devices.tsx';
import { Empty, Icon, IconButton } from './ui.tsx';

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
const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);
/** Ein unsichtbares Zeichen im Eingabefeld: verschwindet es, wurde am Handy gelöscht. */
const SENTINEL = '\u200b';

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
    <div className="shell">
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

function ScreenView() {
  const targets = useServer<Target[]>('screen.targets');
  const [chosen, setChosen] = useState<string | null>(null);
  const target = targets.data?.find((t) => t.id === chosen)?.id ?? targets.data?.[0]?.id ?? null;
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState({ k: 1, x: 0, y: 0 });
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const busy = useRef(0);
  const wake = useRef<() => void>(() => {});
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ x: number; y: number; at: number; moved: boolean; zooming: boolean; hold?: ReturnType<typeof setTimeout> } | null>(null);
  const pinch = useRef<{ dist: number; mid: { x: number; y: number }; zoom: { k: number; x: number; y: number } } | null>(null);
  const wheel = useRef(0);

  // die Liste ändert sich, wenn ein PC dazukommt oder geht
  useEffect(() => {
    const timer = setInterval(() => void targets.reload(), 8000);
    return () => clearInterval(timer);
  }, [targets.reload]);

  // Ein Bild nach dem anderen; nach Eingaben schnell, sonst gemächlich
  useEffect(() => {
    if (!target) return;
    let over = false;
    let hash = '';
    setFrame(null);
    setError(null);
    setZoom({ k: 1, x: 0, y: 0 });
    void (async () => {
      while (!over) {
        if (!document.hidden) {
          try {
            const max = clamp((stage.current?.clientWidth ?? 1200) * Math.max(devicePixelRatio, 1.5), 960, 1920);
            const next = await call<Frame>('screen.frame', { target, max, known: hash });
            if (over) return;
            hash = next.hash;
            setFrame((old) => (next.same ? { ...next, data: old?.data ?? null } : next));
            setError(null);
          } catch (e) {
            if (over) return;
            setError(errorText(e));
            hash = '';
            await new Promise((r) => setTimeout(r, 3000));
          }
        }
        await new Promise<void>((done) => {
          const timer = setTimeout(done, Date.now() - busy.current < 6000 ? 120 : 700);
          wake.current = () => (clearTimeout(timer), done());
        });
      }
    })();
    return () => {
      over = true;
      wake.current();
    };
  }, [target]);

  /** Eingaben in der Reihenfolge, in der sie kamen. */
  const send = useCallback(
    (input: ScreenInput) => {
      if (!target) return;
      busy.current = Date.now();
      queue.current = queue.current.then(async () => {
        try {
          await call('screen.input', { target, ...input });
        } catch (e) {
          setError(errorText(e));
        }
        wake.current();
      });
    },
    [target],
  );

  /** Stelle auf dem fernen Bildschirm als Anteil (auch vergrößert). */
  const at = (x: number, y: number) => {
    const r = image.current!.getBoundingClientRect();
    return { fx: clamp((x - r.left) / r.width, 0, 1), fy: clamp((y - r.top) / r.height, 0, 1) };
  };
  const scroll = (delta: number, x: number, y: number) => {
    const first = !wheel.current;
    wheel.current += delta;
    if (!first) return;
    const where = at(x, y);
    setTimeout(() => {
      const amount = Math.trunc(wheel.current / 60) || Math.sign(wheel.current);
      wheel.current = 0;
      if (amount) send({ a: 'scroll', amount, ...where });
    }, 90);
  };
  const bound = (k: number, x: number, y: number) => {
    const el = stage.current!;
    return { k, x: clamp(x, el.clientWidth * (1 - k), 0), y: clamp(y, el.clientHeight * (1 - k), 0) };
  };
  const two = () => {
    const [a, b] = [...fingers.current.values()];
    return { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y), mid: { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 } };
  };

  const down = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size === 2) {
      clearTimeout(gesture.current?.hold);
      if (gesture.current) gesture.current.zooming = true;
      pinch.current = { ...two(), zoom };
      return;
    }
    const g: NonNullable<typeof gesture.current> = { x: e.clientX, y: e.clientY, at: Date.now(), moved: false, zooming: false };
    gesture.current = g;
    if (e.pointerType === 'touch') {
      g.hold = setTimeout(() => {
        g.moved = true; // der Finger hat schon gezählt
        navigator.vibrate?.(20);
        send({ a: 'right_click', ...at(g.x, g.y) });
      }, 550);
    }
  };
  const move = (e: React.PointerEvent) => {
    if (!fingers.current.has(e.pointerId)) return;
    const last = fingers.current.get(e.pointerId)!;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && fingers.current.size === 2) {
      const now = two();
      const start = pinch.current;
      const box = stage.current!.getBoundingClientRect();
      const k = clamp((start.zoom.k * now.dist) / start.dist, 1, 4);
      // der Punkt unter den Fingern bleibt unter den Fingern
      const px = (start.mid.x - box.left - start.zoom.x) / start.zoom.k;
      const py = (start.mid.y - box.top - start.zoom.y) / start.zoom.k;
      setZoom(bound(k, now.mid.x - box.left - px * k, now.mid.y - box.top - py * k));
      return;
    }
    const g = gesture.current;
    if (!g || g.zooming) return;
    if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 8) return;
    g.moved = true;
    clearTimeout(g.hold);
    if (e.pointerType === 'touch') scroll((last.y - e.clientY) * 2, g.x, g.y);
  };
  const up = (e: React.PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (fingers.current.size < 2) pinch.current = null;
    const g = gesture.current;
    if (!g || fingers.current.size) return;
    gesture.current = null;
    clearTimeout(g.hold);
    if (g.zooming || e.type === 'pointercancel') return;
    if (e.pointerType === 'touch') {
      // zweimal schnell tippen kommt als zwei Klicks an und zählt drüben als Doppelklick
      if (!g.moved) send({ a: 'click', ...at(e.clientX, e.clientY) });
      return;
    }
    if (e.button === 2) send({ a: 'right_click', ...at(e.clientX, e.clientY) });
    else if (g.moved) {
      const to = at(e.clientX, e.clientY);
      send({ a: 'drag', ...at(g.x, g.y), tx: to.fx, ty: to.fy });
    } else send({ a: 'click', ...at(e.clientX, e.clientY) });
    keys.current?.focus();
  };

  if (targets.error) return <Empty title="Nicht erreichbar">{targets.error}</Empty>;
  if (targets.data && !target) return <NoScreen />;

  return (
    <div className="remote">
      <div className="toolbar">
        <div className="seg" role="radiogroup" aria-label="Welcher Bildschirm">
          {targets.data?.map((t) => (
            <button key={t.id} role="radio" aria-checked={t.id === target} aria-selected={t.id === target} onClick={() => setChosen(t.id)}>
              {t.name}
            </button>
          ))}
        </div>
        <span className="grow" />
        {zoom.k > 1 && (
          <button className="ob-btn" data-size="sm" onClick={() => setZoom({ k: 1, x: 0, y: 0 })}>
            {zoom.k.toFixed(1)}× zurücksetzen
          </button>
        )}
        <IconButton icon="pen" label="Tastatur" onClick={() => keys.current?.focus()} />
      </div>
      {error && <p className="note danger">{error}</p>}
      <div className="remote-stage" ref={stage}>
        {frame?.data ? (
          <div
            className="remote-picture"
            style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.k})`, aspectRatio: `${frame.width} / ${frame.height}`, '--ratio': frame.width / frame.height, '--k': zoom.k } as React.CSSProperties}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onContextMenu={(e) => e.preventDefault()}
            onWheel={(e) => scroll(e.deltaY, e.clientX, e.clientY)}
          >
            <img ref={image} src={`data:image/jpeg;base64,${frame.data}`} alt="Ferner Bildschirm" draggable={false} />
            {frame.cursor && frame.cursor.fx >= 0 && frame.cursor.fx <= 1 && frame.cursor.fy >= 0 && frame.cursor.fy <= 1 && (
              <span className="remote-cursor" style={{ left: `${frame.cursor.fx * 100}%`, top: `${frame.cursor.fy * 100}%` }} />
            )}
          </div>
        ) : (
          <p className="ob-muted screen-wait">{error ? '' : 'Bild wird geholt …'}</p>
        )}
        <textarea
          ref={keys}
          className="keys"
          aria-label="Eingabe an den fernen Rechner"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          defaultValue={SENTINEL}
          onFocus={(e) => e.currentTarget.setSelectionRange(1, 1)}
          onInput={(e) => {
            const value = e.currentTarget.value;
            e.currentTarget.value = SENTINEL;
            const text = value.replaceAll(SENTINEL, '');
            if (text) send({ a: 'type', text });
            else if (!value) send({ a: 'key', key: 'backspace' });
          }}
          onPaste={(e) => {
            e.preventDefault();
            send({ a: 'type', text: e.clipboardData.getData('text') });
          }}
          onKeyDown={(e) => {
            const combo = (e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState('AltGraph');
            const name = NAMED[e.key] ?? (/^F\d\d?$/.test(e.key) ? e.key.toLowerCase() : combo && /^[a-z0-9]$/i.test(e.key) ? e.key.toLowerCase() : null);
            if (!name) return;
            e.preventDefault();
            const mods = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'win'].filter(Boolean);
            send({ a: 'key', key: [...mods, name].join('+') });
          }}
        />
      </div>
      <div className="remote-keys" role="toolbar" aria-label="Sondertasten">
        <button className="ob-btn" data-size="sm" onClick={() => keys.current?.focus()}>
          <Icon name="pen" />
          Tippen
        </button>
        {KEYS.map(([label, key]) => (
          <button key={key} className="ob-btn" data-size="sm" onPointerDown={(e) => e.preventDefault()} onClick={() => send({ a: 'key', key })}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
