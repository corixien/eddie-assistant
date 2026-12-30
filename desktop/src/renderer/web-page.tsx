/**
 * Die echte Seite einer Quelle, in Eddie drin: am PC ein Chromium-Tab, am Handy eine WebView der App. Beide nehmen
 * dieselben Befehle (`web.source.*`); hier wird nur die Fläche ausgemessen und der Stand der Seite gezeigt.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { app, call, errorText, onPhone, useEvent, useServer } from './api.ts';
import { SaveOffer } from './browser.tsx';
import { usePageArea } from './page-area.ts';
import { Empty, Icon, IconButton } from './ui.tsx';
import { usePinnedKey, type VaultStatus } from './vault.tsx';

export interface PageState {
  key: string;
  url: string;
  title: string;
  error: string;
  loading: boolean;
  canBack: boolean;
  offer?: { domain: string; username: string; update: boolean } | null;
  logins?: { id: string; name: string; username: string }[];
  /** Eddie sieht diese Seite mit (nur am PC, auf dem er läuft) */
  shared?: boolean;
}

export const domain = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

interface Props {
  /** Schlüssel der Seite: bleibt sie dieselbe, bleibt ihr Stand erhalten */
  pageKey: string;
  url: string;
  /** im Profil von Eddie: seine Prüfungen nutzen dieselbe Anmeldung */
  eddie: boolean;
  /** Kopfzeile bauen; die Knöpfe für die Seite kommen fertig mit */
  head(state: PageState | null, controls: ReactNode): ReactNode;
  /** liegt etwas über der Seite (z. B. das Formular zum Ändern), dann das statt der Seite */
  cover?: ReactNode;
}

export function WebPage({ pageKey, url, eddie, head, cover }: Props) {
  const [state, setState] = useState<PageState | null>(null);
  const [opened, setOpened] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEvent('web.source.state', (s: PageState) => s.key === pageKey && setState(s));
  useEffect(() => {
    setError(null);
    void app('web.source.open', { key: pageKey, url, eddie }).then(
      () => setOpened(url),
      (failure) => setError(errorText(failure)),
    );
  }, [pageKey, url, eddie]);
  const failed = error || state?.error;
  const act = (action: string, params: object = {}) => void app(`web.source.${action}`, { key: pageKey, ...params }).catch((failure) => setError(errorText(failure)));
  const area = usePageArea(
    opened !== url || !!cover || !!failed,
    (rect) => void app('web.source.bounds', { key: pageKey, ...rect }),
    () => void app('web.source.leave', { key: pageKey }),
  );

  // gespeicherte Zugänge gibt es am PC; am Handy füllt Android selbst aus
  const status = useServer<VaultStatus>('vault.status', undefined, ['vault']);
  const pinned = usePinnedKey(status.data?.publicKey);
  const logins = state?.logins ?? [];
  const web = (action: string, params?: unknown) => app(`web.${action}`, params).catch((failure) => setError(errorText(failure)));

  const controls = (
    <>
      {!cover && !onPhone() && (
        <span className="source-nav">
          <button type="button" className="ob-btn source-prev" data-variant="ghost" data-size="icon" aria-label="Seite zurück" title="Seite zurück (Alt+Links)" disabled={!state?.canBack} onClick={() => act('back')}>
            <Icon name="chevron" />
          </button>
          <IconButton icon="home" label="Zur Startseite der Quelle" onClick={() => act('home')} />
        </span>
      )}
      {!cover && <IconButton icon="refresh" label="Seite neu laden" onClick={() => (setError(null), act('reload'))} />}
      {!cover && !!logins.length && !state?.offer && (
        <button type="button" className="ob-btn source-login" data-size="sm" data-variant="primary" title={`Als ${logins[0]!.username || logins[0]!.name} anmelden`} onClick={() => void web('fill', { entry: logins[0]!.id })}>
          <Icon name="key" />
          <span>Anmelden</span>
        </button>
      )}
    </>
  );

  return (
    <div className="source-view">
      {head(state, controls)}
      {state?.offer && status.data && <SaveOffer offer={state.offer} status={status.data} blocked={!!pinned?.changed} onDone={() => (void web('offerDone'), void status.reload())} />}
      <div className={state?.loading && !cover ? 'source-progress on' : 'source-progress'} role="progressbar" aria-label="Seite lädt" aria-hidden={!state?.loading} />
      <div className="source-page" ref={area}>
        {cover ? (
          <div className="source-cover">{cover}</div>
        ) : failed ? (
          <Empty title="Die Seite ist nicht erreichbar">
            {failed}
            <span className="examples">
              <button className="ob-btn" data-size="sm" data-variant="primary" onClick={() => (setError(null), act('reload'))}>
                Erneut versuchen
              </button>
            </span>
          </Empty>
        ) : (
          !state?.url && <p className="ob-muted loading source-wait">Lädt …</p>
        )}
      </div>
    </div>
  );
}

/** Die Adresse der eigenen Dayloop-App eintragen; sie gilt für PC und Handy. */
export function DayloopAddress({ current, saved }: { current: string; saved(): void }) {
  const [url, setUrl] = useState(current);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="column source-setup"
      onSubmit={(e) => {
        e.preventDefault();
        const dayloopUrl = url.trim().replace(/^(?!https?:)/i, 'https://');
        void call('settings.set', { patch: { dayloopUrl } }).then(saved, (failure) => setError(errorText(failure)));
      }}
    >
      <p className="ob-muted">Wo läuft deine Dayloop-App? Danach ist sie hier ganz drin, mit Aufgaben, Kalender, Gewohnheiten und Fokus.</p>
      <div className="row">
        <input className="ob-input grow" aria-label="Adresse deiner Dayloop-App" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
        <button className="ob-btn" data-variant="primary" disabled={!url.trim()}>
          Speichern
        </button>
      </div>
      {error && <p className="note danger">{error}</p>}
    </form>
  );
}
