/** Auswahlfelder und Rückfragen im Eddie-Stil, statt der eckigen Fenster des Systems. */
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ui.tsx';

export interface Choice {
  value: string;
  label: string;
  hint?: string;
}

export function Select({ value, choices, onChange, label, placeholder = 'Wählen …', className = '', disabled }: { value: string; choices: Choice[]; onChange(value: string): void; label: string; placeholder?: string; className?: string; disabled?: boolean }) {
  const id = `s${useId().replace(/[^a-z0-9]/gi, '')}`;
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const current = choices.find((c) => c.value === value);
  // in einem offenen Dialog muss die Liste darin liegen, sonst lässt sie sich nicht anklicken
  const [host, setHost] = useState<Element | null>(null);
  useLayoutEffect(() => setHost(button.current?.closest('dialog') ?? document.body), []);
  const options = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])];

  // Die Liste sitzt fest im Fenster: unter dem Feld, oder darüber, wenn unten kein Platz ist.
  useLayoutEffect(() => {
    const box = menu.current;
    if (!open || !box || !button.current) return;
    const at = button.current.getBoundingClientRect();
    const below = innerHeight - at.bottom - 12;
    const above = at.top - 12;
    const up = below < Math.min(box.scrollHeight, 240) && above > below;
    box.style.minWidth = `${at.width}px`;
    box.style.maxHeight = `${Math.min(320, up ? above : below)}px`;
    box.style.top = up ? '' : `${at.bottom + 6}px`;
    box.style.bottom = up ? `${innerHeight - at.top + 6}px` : '';
    box.style.left = `${Math.max(8, Math.min(at.left, innerWidth - box.offsetWidth - 8))}px`;
    box.style.transformOrigin = up ? 'bottom left' : 'top left';
    const selected = options().find((o) => o.getAttribute('aria-selected') === 'true') ?? options()[0];
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) menu.current?.hidePopover();
    };
    addEventListener('scroll', close, true);
    addEventListener('resize', close);
    return () => {
      removeEventListener('scroll', close, true);
      removeEventListener('resize', close);
    };
  }, [open]);

  const pick = (next: string) => {
    menu.current?.hidePopover();
    button.current?.focus();
    if (next !== value) onChange(next);
  };

  return (
    <>
      <button ref={button} type="button" className={`ob-input select ${className}`} popoverTarget={id} aria-haspopup="listbox" aria-expanded={open} aria-label={label} disabled={disabled}>
        <span className={current ? 'select-value' : 'select-value ob-muted'}>{current?.label ?? placeholder}</span>
        <Icon name="chevron" />
      </button>
      {host && createPortal(
        <div
          ref={menu}
          id={id}
          popover="auto"
          role="listbox"
          aria-label={label}
          className="ob-menu select-menu"
          onToggle={(e) => setOpen((e.nativeEvent as ToggleEvent).newState === 'open')}
          onKeyDown={(e) => {
            const list = options();
            const at = list.indexOf(document.activeElement as HTMLButtonElement);
            let next: HTMLButtonElement | undefined;
            if (e.key === 'ArrowDown') next = list[Math.min(at + 1, list.length - 1)];
            else if (e.key === 'ArrowUp') next = list[Math.max(at - 1, 0)];
            else if (e.key === 'Home') next = list[0];
            else if (e.key === 'End') next = list.at(-1);
            else if (e.key === 'Tab') return menu.current?.hidePopover();
            else if (e.key.length === 1 && e.key !== ' ') {
              const letter = e.key.toLowerCase();
              next = [...list.slice(at + 1), ...list].find((o) => o.textContent?.trim().toLowerCase().startsWith(letter));
            }
            if (!next) return;
            e.preventDefault();
            next.focus();
          }}
        >
          {choices.map((c) => (
            <button key={c.value} type="button" role="option" aria-selected={c.value === value} className="ob-menu-item" onClick={() => pick(c.value)}>
              <span className="grow">
                {c.label}
                {c.hint && <span className="ob-muted small"> {c.hint}</span>}
              </span>
              {c.value === value && <Icon name="check" />}
            </button>
          ))}
        </div>,
        host,
      )}
    </>
  );
}

const two = (n: number) => String(n).padStart(2, '0');
const quarters = Array.from({ length: 96 }, (_, i) => `${two(Math.floor(i / 4))}:${two((i % 4) * 15)}`);

/** Uhrzeit in Viertelstunden; eine andere gespeicherte Zeit bleibt wählbar. */
export function TimeSelect({ value, onChange, label, none }: { value: string; onChange(value: string): void; label: string; none?: string }) {
  const times = value && !quarters.includes(value) ? [...quarters, value].sort() : quarters;
  return <Select className="narrow ob-num" label={label} value={value} onChange={onChange} choices={[...(none ? [{ value: '', label: none }] : []), ...times.map((t) => ({ value: t, label: t }))]} />;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** Die nächste volle Stunde als „JJJJ-MM-TTThh:mm“. */
export function nextHour(): string {
  const next = new Date(Date.now() + 3600_000);
  return `${dayKey(next)}T${two(next.getHours())}:00`;
}

/** Zeitpunkt aus Tag und Uhrzeit, als „JJJJ-MM-TTThh:mm“; leer ist die nächste volle Stunde. */
export function WhenPicker({ value, onChange }: { value: string; onChange(value: string): void }) {
  const [day, time] = (value || nextHour()).split('T');
  const days = Array.from({ length: 30 }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() + i);
    const named = date.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
    return { value: dayKey(date), label: i === 0 ? 'Heute' : i === 1 ? 'Morgen' : named };
  });
  return (
    <>
      <Select className="narrow" label="Tag" value={day!} onChange={(d) => onChange(`${d}T${time}`)} choices={days} />
      <TimeSelect label="Uhrzeit" value={time!} onChange={(t) => onChange(`${day}T${t}`)} />
    </>
  );
}

/* ---------- Rückfrage ---------- */

interface Question {
  text: string;
  yes: string;
  danger: boolean;
  answer(ok: boolean): void;
}

let question: Question | null = null;
const listeners = new Set<() => void>();
const publish = (next: Question | null) => {
  question = next;
  listeners.forEach((listener) => listener());
};

/** Statt window.confirm: eine Rückfrage im Eddie-Stil. */
export function ask(text: string, yes = 'Ja', danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    question?.answer(false);
    publish({
      text,
      yes,
      danger,
      answer: (ok) => {
        publish(null);
        resolve(ok);
      },
    });
  });
}

export function Ask() {
  const shown = useSyncExternalStore(
    (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    () => question,
  );
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (shown && !dialog.current?.open) dialog.current?.showModal();
    else if (!shown) dialog.current?.close();
  }, [shown]);
  return (
    <dialog ref={dialog} className="ask" onCancel={(e) => (e.preventDefault(), shown?.answer(false))}>
      <p>{shown?.text}</p>
      <div className="row end">
        <button className="ob-btn" data-variant="ghost" onClick={() => shown?.answer(false)}>
          Abbrechen
        </button>
        <button className="ob-btn" data-variant={shown?.danger ? 'danger' : 'primary'} onClick={() => shown?.answer(true)}>
          {shown?.yes}
        </button>
      </div>
    </dialog>
  );
}
