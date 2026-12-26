/** Eddies Akten ansehen und ändern. */
import { useState } from 'react';
import { call, errorText, useServer, when } from './api.ts';
import type { BrainEntry } from '../../../shared/protocol.ts';
import { Empty, Icon, IconButton } from './ui.tsx';
import { ask } from './select.tsx';

type Hit = { path: string; line: number; text: string };

export function Brain() {
  const tree = useServer<BrainEntry[]>('brain.list', undefined, ['brain']);
  const trash = useServer<{ id: string; path: string; why: string; ts: number }[]>('brain.trash', undefined, ['brain']);
  const [path, setPath] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = text !== saved;

  const open = async (next: string) => {
    if (dirty && !(await ask('Ungespeicherte Änderungen verwerfen?', 'Verwerfen'))) return;
    try {
      const content = await call<string>('brain.read', { path: next });
      setPath(next);
      setText(content);
      setSaved(content);
      setShowTrash(false);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const save = async () => {
    try {
      await call('brain.write', { path, content: text });
      setSaved(text);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const create = async () => {
    const name = query.trim().toLowerCase().replace(/[^\p{L}\p{N}/ -]/gu, '').replace(/ +/g, '-');
    if (!name) return;
    const next = `${name.includes('/') ? name : `projekte/${name}`}.md`;
    try {
      await call('brain.write', { path: next, content: `# ${query.trim().split('/').pop()}\n` });
      setQuery('');
      setHits(null);
      await open(next);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="split">
      <aside className="split-side">
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void call<Hit[]>('brain.search', { q: query }).then(setHits);
          }}
        >
          <input
            className="ob-input grow"
            placeholder="Suchen oder neue Akte"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!e.target.value) setHits(null);
            }}
          />
          <IconButton icon="plus" label="Neue Akte mit diesem Namen" disabled={!query.trim()} onClick={() => void create()} />
        </form>
        <div className="tree">
          {hits
            ? hits.map((h, i) => (
                <button key={i} className="tree-item" onClick={() => void open(h.path)}>
                  <span>{h.path}</span>
                  <span className="ob-muted small clip">{h.text}</span>
                </button>
              ))
            : tree.data?.map((e) =>
                e.dir ? (
                  <div key={e.path} className="tree-dir">
                    <Icon name="folder" />
                    {e.path}
                  </div>
                ) : (
                  <button key={e.path} className={`tree-item ${e.path.includes('/') ? 'nested' : ''}`} aria-current={path === e.path ? 'true' : undefined} onClick={() => void open(e.path)}>
                    {e.path.split('/').pop()}
                  </button>
                ),
              )}
          {hits && !hits.length && <p className="ob-muted small">Nichts gefunden.</p>}
        </div>
        <button className="ob-btn" data-size="sm" data-variant="ghost" aria-pressed={showTrash} onClick={() => setShowTrash(!showTrash)}>
          <Icon name="trash" />
          Papierkorb
        </button>
      </aside>
      <section className="split-main">
        {(error || tree.error) && <p className="note danger">{error ?? tree.error}</p>}
        {showTrash ? (
          <div className="list">
            {!trash.data?.length && <p className="ob-muted">Der Papierkorb ist leer.</p>}
            {trash.data?.map((t) => (
              <div key={t.id} className="row-item">
                <div className="grow">
                  <div>{t.path}</div>
                  <div className="ob-muted small">
                    {t.why === 'geloescht' ? 'gelöscht' : 'alte Fassung'} · {when(t.ts)}
                  </div>
                </div>
                <button className="ob-btn" data-size="sm" onClick={() => void call('brain.restore', { id: t.id }).catch((e) => setError(errorText(e)))}>
                  Zurückholen
                </button>
              </div>
            ))}
          </div>
        ) : path ? (
          <>
            <header className="view-head">
              <h2>{path}</h2>
              <div className="row">
                {path !== 'haftzettel.md' && (
                  <IconButton
                    icon="trash"
                    label="In den Papierkorb"
                    onClick={() =>
                      void call('brain.delete', { path }).then(
                        () => (setPath(null), setText(''), setSaved('')),
                        (e) => setError(errorText(e)),
                      )
                    }
                  />
                )}
                <button className="ob-btn" data-size="sm" data-variant="primary" disabled={!dirty} onClick={() => void save()}>
                  Speichern
                </button>
              </div>
            </header>
            <textarea
              className="ob-input editor"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                  e.preventDefault();
                  void save();
                }
              }}
              aria-label={`Inhalt von ${path}`}
            />
          </>
        ) : (
          <Empty title="Eddies Gehirn">Öffne eine Akte. Alles hier sind einfache Textdateien, die du ändern darfst.</Empty>
        )}
      </section>
    </div>
  );
}
