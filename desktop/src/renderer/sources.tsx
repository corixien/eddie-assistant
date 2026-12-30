/**
 * Quellen: jeder Dienst, den Eddie für dich liest und bedient, als eine Liste. Antippen öffnet ihn: seine Seite im
 * Browser-Reiter (derselbe Tab, den Eddie benutzt) oder die Original-App. Das Zahnrad stellt ein, ob er in der
 * Zusammenfassung steht und was Eddie dort tun soll.
 */
import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { TEMPLATES, type Service, type ServiceKind, type Way } from '../../../shared/services.ts';
import { app, call, errorText, onPhone, useEvent, useServer } from './api.ts';
import { useSummary } from './summary.tsx';
import { ask } from './select.tsx';
import { Tools, type ToolRef } from './tools.tsx';
import { Icon, IconButton } from './ui.tsx';

const LOOK: Record<ServiceKind, [icon: string, color: string]> = {
  whatsapp: ['chat', '#3fbf5f'],
  signal: ['send', '#3a76f0'],
  telegram: ['send', '#2e9fe6'],
  discord: ['chat', '#7c7cf5'],
  gmail: ['mail', '#ef4b5f'],
  mail: ['mail', '#ef4b5f'],
  school: ['file', '#f2b01e'],
  page: ['globe', '#14b8a6'],
  dayloop: ['check', '#7c7cf5'],
  calendar: ['calendar', '#3d8bff'],
  timetable: ['clock', '#f2b01e'],
  program: ['terminal', '#97979e'],
  connection: ['bot', '#f2b01e'],
};

function Tile({ kind }: { kind: ServiceKind }) {
  const [icon, color] = LOOK[kind];
  return (
    <span className="source-icon" style={{ '--c': color } as CSSProperties}>
      <Icon name={icon} />
    </span>
  );
}

/** Die drei Reiter von „Quellen“: die Dienste, Eddies Browser, und die Programme und Verbindungen. */
export type Pane = 'overview' | 'browser' | 'tools';
const PANES: [Pane, string][] = [
  ['overview', 'Übersicht'],
  ['browser', 'Browser'],
  ['tools', 'CLI & MCP'],
];

export function PaneTabs({ pane, onPane }: { pane: Pane; onPane(pane: Pane): void }) {
  return (
    <div className="seg panes" role="tablist" aria-label="Quellen">
      {PANES.map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={pane === id} onClick={() => onPane(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** Zum Chat mit Eddie; mit `text` steht der schon im Feld. */
function talkTo(text: string, goChat: () => void): void {
  if (onPhone()) return void app('native.chat', text ? { text } : undefined);
  if (text) sessionStorage.setItem('eddie.prefill', text);
  localStorage.setItem('chat.who', 'eddie');
  dispatchEvent(new Event('eddie:who'));
  goChat();
}

interface Props {
  goChat(): void;
  pane: Pane;
  onPane(pane: Pane): void;
  browser: ReactNode;
  /** die Seite eines Dienstes in seinem Tab zeigen */
  openPage(url: string): Promise<unknown>;
}

export function Sources({ goChat, pane, onPane, browser, openPage }: Props) {
  const services = useServer<Service[]>('services.list', undefined, ['settings']);
  const summary = useSummary();
  /** die Kennung des Dienstes, dessen Zahnrad-Blatt offen ist */
  const [sheet, setSheet] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [tool, setTool] = useState<ToolRef | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = services.data ?? [];
  const open = list.find((s) => s.id === sheet);
  const inside = !!open || adding;
  const running = !!summary.data?.running;

  const close = () => (setSheet(null), setAdding(false), setError(null));
  // am Handy gehört „Zurück“ der App: sie muss wissen, ob hier noch etwas offen ist
  useEffect(() => {
    if (onPhone()) void app('native.detail', { open: inside }).catch(() => {});
    return () => void (onPhone() && app('native.detail', { open: false }).catch(() => {}));
  }, [inside]);
  useEvent('native.back', close);

  const fail = (failure: unknown) => setError(errorText(failure));
  const show = (url: string) => {
    close();
    void openPage(url).then(() => onPane('browser'), fail);
  };
  const tap = (s: Service) => {
    setError(null);
    if (s.open.how === 'browser') return show(s.open.url);
    if (s.open.how === 'none') return setSheet(s.id);
    // die Original-App: am Handy die App, am PC Chrome bzw. das Programm
    if (onPhone()) return void app('native.app', { app: s.kind, url: s.open.url }).catch(fail);
    if (s.kind === 'signal') return void app('openSignal').catch(() => setSheet(s.id));
    void app('openOutside', { url: s.open.url }).catch(fail);
  };
  // gleich in den Chat: dort steht, woran Eddie ist, und dann der Bericht
  const summarize = () => {
    setError(null);
    void call('summary.run').then(() => talkTo('', goChat), fail);
  };

  const tabs = <PaneTabs pane={pane} onPane={(next) => (close(), setTool(null), onPane(next))} />;
  // in allen drei Bereichen dieselbe Leiste, damit die Reiter nicht unter dem Finger wegrutschen
  const header = (action?: ReactNode) => (
    <div className="quellen-bar">
      {tabs}
      <span className="grow" />
      {action}
    </div>
  );

  if (pane === 'browser')
    return (
      <div className="quellen-browser">
        {header()}
        {browser}
      </div>
    );
  if (pane === 'tools')
    return (
      <>
        {header()}
        <Tools
          head={null}
          open={tool}
          onOpen={setTool}
          talk={(text) => talkTo(text, goChat)}
          onService={(name) => {
            setTool(null);
            onPane('overview');
            setSheet(list.find((s) => s.name === name)?.id ?? null);
          }}
        />
      </>
    );

  return (
    <>
    {header(
      <button className="round primary source-add" aria-label="Dienst hinzufügen" title="Dienst hinzufügen" onClick={() => (setSheet(null), setAdding(true))}>
        <Icon name="plus" />
      </button>,
    )}
    <div className="column wide sources">
      {(error || services.error) && !inside && <p className="note danger">{error ?? services.error}</p>}
      <section>
        <button type="button" className="ob-btn summarize" data-variant="primary" disabled={running} onClick={summarize}>
          <Icon name="today" />
          <span>{running ? 'Liest deine Dienste …' : 'Alles zusammenfassen'}</span>
        </button>
      </section>

      {!services.data && !services.error && <p className="ob-muted loading">Lädt …</p>}
      <div className="source-grid">
        {list.map((s) => (
          <div key={s.id} className={s.on ? 'service-row ob-section' : 'service-row ob-section off'}>
            <button type="button" className="service-main" onClick={() => tap(s)}>
              <Tile kind={s.kind} />
              <span className="source-text">
                <strong className="clip">{s.name}</strong>
                <span className={s.missing ? 'small clip danger-text' : 'small clip ob-muted'}>{s.missing || [`über ${s.via}`, !s.on && 'nicht in der Zusammenfassung'].filter(Boolean).join(' · ')}</span>
              </span>
            </button>
            <IconButton icon="gear" label={`${s.name} einstellen`} onClick={() => (setError(null), setAdding(false), setSheet(s.id))} />
          </div>
        ))}
      </div>

      {open && <ServiceSheet key={open.id} service={open} onClose={close} saved={() => void services.reload()} talk={(text) => (close(), talkTo(text, goChat))} />}
      {adding && (
        <AddSheet
          services={list}
          onClose={close}
          existing={(id) => (setAdding(false), setSheet(id))}
          added={async (id) => {
            await services.reload();
            const fresh = (await call<Service[]>('services.list')).find((s) => s.id === id);
            setAdding(false);
            // eine neue Seite gleich zeigen, damit man sich anmelden kann
            if (fresh?.open.how === 'browser') show(fresh.open.url);
            else setSheet(id);
          }}
          program={() => (close(), onPane('tools'))}
        />
      )}
    </div>
    </>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose();
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-label={title}>
        <header className="popup-head">
          <strong className="clip">{title}</strong>
          <span className="grow" />
          <IconButton icon="close" label="Schließen" onClick={onClose} />
        </header>
        {children}
      </div>
    </div>
  );
}

const addressLabel = (kind: ServiceKind) => (kind === 'timetable' ? 'Link zum Google-Sheet' : kind === 'dayloop' ? 'Adresse deiner Dayloop-App' : kind === 'calendar' ? 'iCal-Adresse' : 'Adresse der Seite');

const WAYS: [Way | 'auto', string][] = [
  ['auto', 'Automatisch'],
  ['direct', 'Verbindung'],
  ['browser', 'Browser'],
];
const wayHint = (s: Service, way: Way | 'auto') =>
  way === 'auto' ? `Nimmt ${s.connection}. Geht das nicht, liest er die Seite im Browser.` : way === 'direct' ? `Nur ${s.connection}.` : 'Liest und bedient die Seite in seinem Browser.';

/** Was man zu einem Dienst einstellen kann. */
function ServiceSheet({ service: s, onClose, saved, talk }: { service: Service; onClose(): void; saved(): void; talk(text: string): void }) {
  const [on, setOn] = useState(s.on);
  const [name, setName] = useState(s.name);
  const [way, setWay] = useState(s.way);
  const [task, setTask] = useState(s.task);
  const [url, setUrl] = useState(s.url ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const tool = s.id.startsWith('tool:');
  const mailbox = s.connection === 'Postfach (IMAP)';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await call('services.save', {
        id: s.id,
        ...(tool ? {} : { on }),
        // nur Geändertes: der vorausgefüllte Auftrag soll ein Vorschlag bleiben
        ...(task !== s.task ? { task } : {}),
        ...(name.trim() !== s.name ? { name } : {}),
        ...(way !== s.way ? { way } : {}),
        ...(s.url !== undefined && url !== s.url ? { url } : {}),
        ...(password ? { password } : {}),
      });
      saved();
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  const remove = async () => {
    if (!(await ask(`„${s.name}“ entfernen?`, 'Entfernen'))) return;
    try {
      await call('services.remove', { id: s.id });
      saved();
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <Sheet title={s.name} onClose={onClose}>
      <form className="tool-task" onSubmit={(e) => void submit(e)}>
        {!tool && (
          <label className="field">
            <span>Name</span>
            <input className="ob-input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        {s.ways.length > 1 ? (
          <div className="field">
            <span>Wie Eddie hier arbeitet</span>
            <div className="seg fill" role="tablist" aria-label="Weg">
              {WAYS.map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={way === id} onClick={() => setWay(id)}>
                  {label}
                </button>
              ))}
            </div>
            <span className="small">{wayHint(s, way)}</span>
          </div>
        ) : (
          <p className="ob-muted small">Eddie nutzt dafür: {s.via}</p>
        )}
        {!tool && (
          <label className="toggle-row">
            <span>
              <span>In der Zusammenfassung</span>
              <span className="ob-muted small">Eddie liest es mit, wenn er zusammenfasst.</span>
            </span>
            <input type="checkbox" className="switch" aria-label="In der Zusammenfassung" checked={on} onChange={(e) => setOn(e.target.checked)} />
          </label>
        )}
        <label className="field">
          <span>Was soll Eddie hier tun oder beachten?</span>
          <textarea className="ob-input" rows={4} maxLength={600} value={task} placeholder="z. B. Sag mir, wenn die Familie schreibt." onChange={(e) => setTask(e.target.value)} />
        </label>
        {s.url !== undefined && (
          <label className="field">
            <span>{addressLabel(s.kind)}</span>
            <input className="ob-input" value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} />
          </label>
        )}
        {mailbox && (
          <label className="field">
            <span>{s.missing ? 'App-Passwort' : 'Neues App-Passwort (leer = unverändert)'}</span>
            <input className="ob-input" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        <button type="button" className="ob-btn ask-eddie" onClick={() => talk(`Ändere die Quelle „${s.name}“: `)}>
          <Icon name="chat" />
          <span>Mit Eddie ändern</span>
        </button>
        {error && <p className="note danger">{error}</p>}
        <div className="row tool-buttons">
          {s.own && (
            <button type="button" className="ob-btn" data-variant="ghost" onClick={() => void remove()}>
              Entfernen
            </button>
          )}
          <span className="grow" />
          <button className="ob-btn" data-variant="primary">
            Speichern
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** „+“: bekannte Dienste als Kacheln, dazu eine eigene Webseite oder ein Programm. */
function AddSheet({ services, onClose, existing, added, program }: { services: Service[]; onClose(): void; existing(id: string): void; added(id: string): Promise<void>; program(): void }) {
  /** die Kachel, für die noch eine Adresse fehlt; „page“ für eine eigene Webseite */
  const [form, setForm] = useState<{ template?: string; name: string } | null>(null);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const present = (t: (typeof TEMPLATES)[number]) => services.find((s) => s.kind === t.kind && ((t.kind !== 'school' && t.kind !== 'mail') || t.match.test(`${s.name} ${s.url ?? ''}`)));
  const add = (input: { template?: string; name?: string; url?: string }) =>
    void call<string>('services.add', input)
      .then(added)
      .catch((failure) => setError(errorText(failure)));
  const pick = (t: (typeof TEMPLATES)[number]) => {
    const there = present(t);
    if (there) return existing(there.id);
    if (t.add && (t.add.url || t.add.type === 'signal')) return add({ template: t.id });
    setName(t.name);
    setForm({ template: t.id, name: t.name });
  };

  return (
    <Sheet title={form ? form.name : 'Dienst hinzufügen'} onClose={onClose}>
      {form ? (
        <form
          className="tool-task"
          onSubmit={(e) => {
            e.preventDefault();
            add({ template: form.template, name, url });
          }}
        >
          <label className="field">
            <span>Name</span>
            <input className="ob-input" maxLength={60} required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Adresse der Seite</span>
            <input className="ob-input" required autoFocus value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} />
          </label>
          {error && <p className="note danger">{error}</p>}
          <div className="row tool-buttons">
            <button type="button" className="ob-btn" data-variant="ghost" onClick={() => (setForm(null), setError(null))}>
              Zurück
            </button>
            <span className="grow" />
            <button className="ob-btn" data-variant="primary">
              Hinzufügen
            </button>
          </div>
        </form>
      ) : (
        <div className="tool-task">
          {error && <p className="note danger">{error}</p>}
          <div className="source-kinds">
            {TEMPLATES.map((t) => {
              const there = !!present(t);
              return (
                <button key={t.id} type="button" className={there ? 'source-kind present' : 'source-kind'} onClick={() => pick(t)}>
                  <Tile kind={t.kind} />
                  {/* sonst bricht der lange Name in der schmalen Kachel mitten im Wort */}
                  <strong>{t.name.replace('ungsplan', 'ungs\u00adplan')}</strong>
                  <span className="ob-muted small">{there ? 'schon dabei' : 'hinzufügen'}</span>
                </button>
              );
            })}
            <button type="button" className="source-kind" onClick={() => (setName(''), setForm({ name: 'Eigene Webseite' }))}>
              <Tile kind="page" />
              <strong>Eigene Webseite</strong>
              <span className="ob-muted small">beliebige Adresse</span>
            </button>
            <button type="button" className="source-kind" onClick={program}>
              <Tile kind="program" />
              <strong>Programm (CLI)</strong>
              <span className="ob-muted small">unter CLI &amp; MCP</span>
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
