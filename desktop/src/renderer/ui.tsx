/** Kleine Bausteine: Icon, Eddie-Figur, Nachrichtenliste, Eingabe, Rückfragen. */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { app, call, onPhone, time, useEvent, type PendingApproval } from './api.ts';
import { useAttachments, type Outgoing } from './attach.ts';
import { useDictation } from './dictation.ts';
import type { ChatMessage } from '../../../shared/protocol.ts';
import { Eddie, type Mood } from './figure.tsx';

export function Icon({ name }: { name: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => ref.current?.replaceChildren(window.ob.icon(name)), [name]);
  return <span className="ico" ref={ref} />;
}

export function IconButton({ icon, label, onClick, pressed, disabled, variant = 'ghost' }: { icon: string; label: string; onClick(): void; pressed?: boolean; disabled?: boolean; variant?: string }) {
  return (
    <button type="button" className="ob-btn" data-variant={variant} data-size="icon" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

export { Eddie, type Mood };

/** Sehr sparsames Markdown: Absätze, Listen, Fett, Code und Links – ohne HTML aus dem Text zu übernehmen. */
export function Rich({ text }: { text: string }) {
  const inline = (line: string): ReactNode[] =>
    line.split(/(\*\*[^*]+\*\*|`[^`]+`|https?:\/\/[^\s)]+)/g).map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
      if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return <code key={i}>{part.slice(1, -1)}</code>;
      if (/^https?:\/\//.test(part))
        return (
          <button key={i} className="link" title={part} onClick={() => void app('openExternal', { url: part })}>
            {part.replace(/^https?:\/\//, '').slice(0, 48)}
          </button>
        );
      return <Fragment key={i}>{part}</Fragment>;
    });
  const blocks = text.split(/\n{2,}/);
  return (
    <>
      {blocks.map((block, b) => {
        if (block.startsWith('```')) return <pre key={b}>{block.replace(/^```\w*\n?|```$/g, '')}</pre>;
        const lines = block.split('\n');
        if (lines.every((l) => /^\s*([-*•]|\d+\.)\s/.test(l))) {
          const List = lines.every((l) => /^\s*\d+\./.test(l)) ? 'ol' : 'ul';
          return (
            <List key={b} start={List === 'ol' ? parseInt(lines[0]!, 10) : undefined}>
              {lines.map((l, i) => (
                <li key={i}>{inline(l.replace(/^\s*([-*•]|\d+\.)\s/, ''))}</li>
              ))}
            </List>
          );
        }
        return (
          <p key={b}>
            {lines.map((l, i) => (
              <Fragment key={i}>
                {i > 0 && <br />}
                {inline(l.replace(/^#{1,4}\s/, ''))}
              </Fragment>
            ))}
          </p>
        );
      })}
    </>
  );
}

/** Was in der Liste stehen kann; „step“ ist ein Werkzeugaufruf von Claude Code. */
export type Shown = Omit<ChatMessage, 'role'> & { role: ChatMessage['role'] | 'step' };

export function Messages({ messages, streaming, activity, busy, work = null, loading = false, empty, thinking, under }: { messages: Shown[]; streaming: string; activity: string | null; busy: boolean; work?: string | null; loading?: boolean; empty: ReactNode; thinking?: ReactNode; under?(message: Shown): ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [messages, streaming, activity, busy, work]);
  // erscheint darunter eine Rückfrage, wird die Liste kürzer: das Ende bleibt trotzdem sichtbar
  useEffect(() => {
    const el = box.current!;
    const watch = new ResizeObserver(() => stick.current && (el.scrollTop = el.scrollHeight));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return (
    <div
      className="messages"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      }}
      aria-live="polite"
    >
      {!loading && !messages.length && !busy && !work && empty}
      {messages.map((m) => m.role === 'step' ? (
        <div key={m.id} className="step" title={m.text}>
          <Icon name={m.kind ?? 'dots'} />
          <span>{m.text}</span>
        </div>
      ) : (
        <div key={m.id} className={`msg from-${m.role}`}>
          {m.kind && m.kind !== 'voice' && <span className="tag">{{ briefing: 'Briefing', summary: 'Zusammenfassung', call: 'Anruf', reminder: 'Erinnerung', check: 'Geprüft', limit: 'Limit', error: 'Fehler', share: 'Geteilt', screen: 'Bildschirm' }[m.kind] ?? m.kind}</span>}
          <div className="bubble">
            <Rich text={m.text} />
          </div>
          {under?.(m)}
          <span className="meta ob-num">
            {m.kind === 'voice' && 'diktiert · '}
            {time(m.ts)}
          </span>
        </div>
      ))}
      {(busy || work) && (
        <div className="msg from-eddie">
          {streaming && (
            <div className="bubble">
              <Rich text={streaming} />
            </div>
          )}
          <span className="activity">
            {thinking ?? <Eddie size={18} mood="thinking" />}
            <span className="ob-shimmer">{activity ?? work ?? 'denkt nach'}</span>
          </span>
        </div>
      )}
    </div>
  );
}

/** Die laufende Aufnahme: verwerfen, Pegel, Zeit, fertig. */
function Recorder({ dictation }: { dictation: ReturnType<typeof useDictation> }) {
  const { phase, finish, cancel, level, limit } = dictation;
  const [bars, setBars] = useState<number[]>(() => Array(48).fill(0));
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (phase !== 'recording') return;
    const started = Date.now();
    const timer = setInterval(() => {
      setBars((old) => [...old.slice(1), level()]);
      const past = Math.floor((Date.now() - started) / 1000);
      setSeconds(past);
      if (past >= limit) void finish();
    }, 70);
    return () => clearInterval(timer);
  }, [phase, level, finish, limit]);

  return (
    <div className="recorder">
      <button className="round" aria-label="Diktat verwerfen" title="Verwerfen (Esc)" onClick={cancel}>
        <Icon name="close" />
      </button>
      {phase === 'writing' ? (
        <span className="activity grow">
          <Eddie size={20} mood="thinking" />
          <span className="ob-shimmer">wird geschrieben</span>
        </span>
      ) : (
        <>
          <span className="wave" aria-hidden="true">
            {bars.map((v, i) => (
              <i key={i} style={{ height: `${3 + v * 25}px` }} />
            ))}
          </span>
          <span className="time ob-num">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </span>
        </>
      )}
      <button className="round primary" aria-label="Diktat beenden" title="Fertig (Enter)" disabled={phase !== 'recording'} onClick={() => void finish()}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}

type Via = 'text' | 'voice' | 'screen';

/** Ein Skill, der sich mit /name aufrufen lässt. */
export interface Command {
  name: string;
  description: string;
}
const plain = (text: string) => text.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');

/** Die Liste über dem Feld, solange am Anfang nur „/…“ steht. */
function useCommands(text: string, on: boolean) {
  const [all, setAll] = useState<Command[]>([]);
  const [pick, setPick] = useState(0);
  const [closed, setClosed] = useState(false);
  const typing = on && /^\/[\p{L}\p{N}-]*$/u.test(text);
  useEffect(() => {
    setPick(0);
    if (!typing) return setClosed(false);
    void call<Command[]>('commands.list').then(setAll, () => {});
  }, [typing]);
  useEffect(() => setPick(0), [text]);
  const list = typing && !closed ? all.filter((c) => plain(c.name).startsWith(plain(text.slice(1)))) : [];
  return { list, pick: Math.min(pick, Math.max(0, list.length - 1)), setPick, close: () => setClosed(true) };
}

/** Was man an eine Nachricht hängen kann. */
const ADD: { label: string; icon: string; accept?: string }[] = [
  { label: 'Bild', icon: 'image', accept: 'image/*' },
  { label: 'Video', icon: 'video', accept: 'video/*' },
  { label: 'Audio', icon: 'wave', accept: 'audio/*' },
  { label: 'Datei', icon: 'file', accept: '' },
  { label: 'Ausschnitt', icon: 'crop' },
];
const ART_ICON = { image: 'image', audio: 'wave', video: 'video', datei: 'file' };

/** Das Plus links in der Leiste und sein Menü. */
function AddMenu({ onFiles }: { onFiles(files: File[]): void }) {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const open = () => {
    const el = menu.current!;
    if (el.matches(':popover-open')) return el.hidePopover();
    const r = button.current!.getBoundingClientRect();
    el.style.left = `${Math.max(8, r.left - 4)}px`;
    el.style.bottom = `${innerHeight - r.top + 8}px`;
    el.showPopover();
  };
  return (
    <>
      <button ref={button} type="button" className="round add" aria-label="Anhängen" title="Anhängen" aria-haspopup="menu" onClick={open}>
        <Icon name="plus" />
      </button>
      <div ref={menu} popover="auto" className="ob-menu add-menu" role="menu">
        {ADD.map((entry) => (
          <button
            key={entry.label}
            type="button"
            className="ob-menu-item"
            role="menuitem"
            onClick={() => {
              menu.current!.hidePopover();
              if (entry.accept === undefined) return void app('snip.start');
              input.current!.accept = entry.accept;
              input.current!.click();
            }}
          >
            <Icon name={entry.icon} />
            {entry.label}
          </button>
        ))}
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
    </>
  );
}

export function Composer({ onSend, onStop, busy, placeholder = 'Nachricht an Eddie', autoFocus, attach, claude, commands, initial = '' }: { initial?: string; onSend(text: string, via: Via, images?: string[], files?: Outgoing['files']): Promise<boolean>; onStop(): void; busy: boolean; placeholder?: string; autoFocus?: boolean; attach?: boolean; claude?: boolean; commands?: boolean }) {
  const [text, setText] = useState(initial);
  const slash = useCommands(text, !!commands);
  const complete = (name: string) => {
    setText(`/${name} `);
    field.current?.focus();
  };
  const attached = useAttachments();
  // Anhänge gibt es hier am PC; am Handy hat die App ihre eigene Eingabe
  const attaching = !!attach && !onPhone();
  const take = () => void app<string[]>('attach.take').then((list) => list?.length && attached.addShots(list));
  useEffect(() => {
    if (attaching) take();
  }, [attaching]);
  useEvent('attach', () => attaching && take());
  const field = useRef<HTMLTextAreaElement>(null);
  const dictated = useRef(false);
  // Der Text landet im Feld; erst ansehen, dann senden.
  const dictation = useDictation((words) => {
    dictated.current = true;
    setText((now) => (now.trim() ? `${now.trimEnd()} ${words}` : words));
  });
  const recording = dictation.phase !== 'off';

  useLayoutEffect(() => {
    const el = field.current;
    if (!el || recording) return;
    el.style.height = '0';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text, recording]);
  useEffect(() => {
    if (!autoFocus) return;
    field.current?.focus();
    // hinter den vorgegebenen Anfang, nicht davor
    field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
  }, [autoFocus]);
  // ältere Voiceo-Versionen tippen in das fokussierte Feld: es bleibt auch während der Aufnahme fokussiert
  useEffect(() => {
    field.current?.focus();
  }, [dictation.phase]);
  useEvent('focus-input', () => field.current?.focus());

  const ready = !attached.busy && (!!text.trim() || attached.items.some((i) => !i.error));
  const submit = async () => {
    const value = text.trim();
    if (!ready) return;
    const sent = attached.outgoing();
    if (!sent) return;
    const items = attached.items;
    const shots = items.length > 0 && items.every((i) => i.shot);
    setText('');
    attached.clear();
    const fallback = sent.images.length && !sent.files.length ? 'Was siehst du hier?' : '';
    const ok = await onSend(value || fallback, shots ? 'screen' : dictated.current ? 'voice' : 'text', sent.images.length ? sent.images : undefined, sent.files.length ? sent.files : undefined);
    dictated.current = false;
    if (!ok) (setText(value), attached.restore(items));
  };

  /** Die Frage als neuer Chat bei Claude: dort liegt sie auf allen Geräten. Am Handy hat die App ihren eigenen Knopf. */
  const asking = !!claude && !onPhone() && !!text.trim() && !text.startsWith('/') && !attached.items.length;
  const askClaude = async () => {
    await app('claude.ask', { text: text.trim() });
    setText('');
  };

  /** Aus der Zwischenablage oder hineingezogen: hängt sich an. */
  const paste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (!attaching || !files.length) return;
    e.preventDefault();
    attached.add(files);
  };

  return (
    <div
      className="composer-wrap"
      onDragOver={(e) => attaching && e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => {
        if (!attaching || !e.dataTransfer.files.length) return;
        e.preventDefault();
        attached.add([...e.dataTransfer.files]);
      }}
    >
      {(dictation.error || attached.error) && <p className="note danger">{dictation.error ?? attached.error}</p>}
      {attached.items.length > 0 && (
        <div className="attachments">
          {attached.items.map((item) => (
            <figure key={item.key} className={item.data && !item.error ? 'picture' : 'chip'} title={item.transcript ?? item.name}>
              {item.data && !item.error ? (
                <img src={`data:image/jpeg;base64,${item.data}`} alt={item.name} />
              ) : (
                <>
                  <Icon name={ART_ICON[item.art]} />
                  <figcaption>
                    <span>{item.name}</span>
                    <small className={item.error ? 'danger' : ''}>{item.error ?? item.busy ?? (item.transcript ? 'abgeschrieben' : item.art === 'audio' ? 'ohne Abschrift' : 'bereit')}</small>
                  </figcaption>
                </>
              )}
              {item.data && item.busy && <small className="over">{item.busy}</small>}
              {item.data && item.art === 'video' && <Icon name="play" />}
              <button type="button" aria-label={`${item.name} entfernen`} title="Entfernen" onClick={() => attached.remove(item.key)}>
                <Icon name="close" />
              </button>
            </figure>
          ))}
        </div>
      )}
      {slash.list.length > 0 && !recording && (
        <div className="slash" role="listbox" aria-label="Befehle">
          {slash.list.map((c, i) => (
            <button key={c.name} type="button" role="option" aria-selected={i === slash.pick} className="slash-row" ref={(el) => void (i === slash.pick && el?.scrollIntoView({ block: 'nearest' }))} onPointerDown={(e) => e.preventDefault()} onPointerMove={() => slash.setPick(i)} onClick={() => complete(c.name)}>
              <strong>/{c.name}</strong>
              <span className="clip">{c.description}</span>
            </button>
          ))}
        </div>
      )}
      <div className={`composer ${recording ? 'recording' : ''}`} onClick={(e) => e.target === e.currentTarget && field.current?.focus()}>
        {attaching && !recording && <AddMenu onFiles={attached.add} />}
        <textarea
          ref={field}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => {
            if (recording) dictated.current = true;
            setText(e.target.value);
          }}
          onPaste={paste}
          onKeyDown={(e) => {
            if (slash.list.length && !recording) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                return slash.setPick((slash.pick + (e.key === 'ArrowDown' ? 1 : slash.list.length - 1)) % slash.list.length);
              }
              // Escape schließt erst die Liste, nicht gleich das Fenster
              if (e.key === 'Escape') return void (e.preventDefault(), e.stopPropagation(), slash.close());
              // steht der Befehl schon ganz da, schickt Enter ihn ab
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !slash.list.some((c) => `/${c.name}` === text))) {
                e.preventDefault();
                return complete(slash.list[slash.pick]!.name);
              }
            }
            if (recording && e.key === 'Escape') return dictation.cancel();
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (recording) void dictation.finish();
              else if (e.ctrlKey && asking) void askClaude();
              else void submit();
            }
          }}
        />
        {recording ? (
          <Recorder dictation={dictation} />
        ) : (
          <>
            {!onPhone() && (
              <button className="round" aria-label="Diktieren" title="Diktieren" onClick={() => void dictation.start()}>
                <Icon name="mic" />
              </button>
            )}
            {asking && (
              <button className="round" aria-label="In Claude fragen" title="In Claude fragen (Strg+Enter): neuer Chat auf claude.ai" onClick={() => void askClaude()}>
                <Icon name="external" />
              </button>
            )}
            {busy && !text.trim() && !attached.items.length ? (
              <button className="round primary" aria-label="Abbrechen" title="Abbrechen" onClick={onStop}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <rect x="6.5" y="6.5" width="11" height="11" rx="2.5" fill="currentColor" />
                </svg>
              </button>
            ) : (
              <button className="round primary" aria-label="Senden" title="Senden" disabled={!ready} onClick={() => void submit()}>
                <Icon name="send" />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function Approvals({ list }: { list: PendingApproval[] }) {
  if (!list.length) return null;
  return (
    <div className="approvals">
      {list.map((a) => (
        <div key={a.id} className="approval" role="alertdialog" aria-label={a.title}>
          <div className="approval-head">
            <Icon name="shield" />
            <strong>{a.title}</strong>
          </div>
          <pre>{a.detail}</pre>
          <div className="row">
            <button className="ob-btn" data-size="sm" onClick={() => void app('approval.answer', { id: a.id, allow: false })}>
              Nein
            </button>
            {a.canRemember && (
              <button className="ob-btn" data-size="sm" data-variant="ghost" onClick={() => void app('approval.answer', { id: a.id, allow: true, remember: true })}>
                Immer erlauben
              </button>
            )}
            <button className="ob-btn" data-size="sm" data-variant="primary" onClick={() => void app('approval.answer', { id: a.id, allow: true })}>
              Ja
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function Empty({ title, children, examples, onExample, mark }: { title: string; children?: ReactNode; examples?: string[]; onExample?(text: string): void; mark?: ReactNode }) {
  return (
    <div className="empty">
      {mark ?? <Eddie size={56} />}
      <h3>{title}</h3>
      {children && <p className="ob-muted">{children}</p>}
      {examples && (
        <div className="examples">
          {examples.map((e) => (
            <button key={e} className="ob-btn" data-size="sm" onClick={() => onExample?.(e)}>
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
