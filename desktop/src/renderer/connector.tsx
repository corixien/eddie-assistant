/** „Eigenen Connector hinzufügen“: dieselben Schritte und Anmeldearten wie bei den Custom Connectors in Claude. */
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MAX_HEADERS, type McpAuth, type McpClientKind, type McpDraft, type McpInfo, type McpKeyHeader, type McpProbe, type McpTransport } from '../../../shared/extensions.ts';
import { call, errorText } from './api.ts';
import { Select } from './select.tsx';
import { Icon, IconButton } from './ui.tsx';

const AUTH: [McpAuth, string, string][] = [
  ['oauth', 'OAuth', 'Du meldest dich direkt beim Dienst an.'],
  ['ondemand', 'Bei Bedarf anmelden', 'Verbindet ohne Anmeldung und fragt erst, wenn der Dienst es verlangt.'],
  ['key', 'API-Schlüssel', 'Ein fester Schlüssel, den du hier einträgst.'],
  ['none', 'Ohne Anmeldung', 'Wer die Adresse kennt, darf den Server nutzen.'],
];

const CLIENT: [McpClientKind, string, string][] = [
  ['cimd', 'Eddies veröffentlichte Kennung (CIMD)', 'Nichts einzurichten. Kann der Dienst das nicht, registriert sich Eddie selbst.'],
  ['dcr', 'Automatisch registrieren (DCR)', 'Eddie meldet sich beim Dienst als neuer Client an.'],
  ['own', 'Eigener OAuth-Client', 'Du trägst die Client-ID ein, die du beim Dienst angelegt hast.'],
];

const KEY_HEADERS: { value: McpKeyHeader; label: string }[] = [
  { value: 'bearer', label: 'Authorization: Bearer' },
  { value: 'authorization', label: 'Authorization (ohne Präfix)' },
  { value: 'x-api-key', label: 'x-api-key' },
  { value: 'x-auth-token', label: 'x-auth-token' },
];

const HEADER_NAMES = ['authorization', 'x-api-key', 'x-auth-token'];
const OWN_NAME = 'eigener';

interface Row {
  id: number;
  choice: string;
  custom: string;
  value: string;
  required: boolean;
}

export function ConnectorDialog({ fixedName, onClose, onAdded }: { fixedName?: string; onClose(): void; onAdded(info: McpInfo, auth: McpAuth): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  const [url, setUrl] = useState('');
  const [name, setName] = useState(fixedName ?? '');
  const [found, setFound] = useState<McpProbe | null>(null);
  const [auth, setAuth] = useState<McpAuth>('oauth');
  const [client, setClient] = useState<McpClientKind>('cimd');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [keyHeader, setKeyHeader] = useState<McpKeyHeader>('bearer');
  const [rows, setRows] = useState<Row[]>([]);
  const [transport, setTransport] = useState<McpTransport>('http');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const oauth = auth === 'oauth' || auth === 'ondemand';

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  const look = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const probe = await call<McpProbe>('mcp.probe', { url: url.trim() });
      setFound(probe);
      setAuth(probe.auth);
      setClient(probe.client);
      setTransport(probe.transport);
      if (!fixedName && !name.trim()) setName(probe.name);
    });
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const draft: McpDraft = {
        name: name.trim(),
        url: found!.url,
        transport,
        auth,
        ...(oauth ? { client } : {}),
        ...(oauth && client === 'own' ? { clientId, clientSecret } : {}),
        ...(auth === 'key' ? { apiKey, keyHeader } : {}),
        headers: auth === 'none' ? [] : rows.map((r) => ({ name: (r.choice === OWN_NAME ? r.custom : r.choice).trim(), value: r.value, required: r.required })),
      };
      onAdded(await call<McpInfo>('mcp.add', draft), auth);
      onClose();
    });
  };

  const change = (id: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const detected = (is: boolean) => (found?.detected && is ? <span className="chip ok">Erkannt</span> : null);

  return (
    <dialog ref={dialog} className="connector" aria-labelledby="connector-title" onCancel={(e) => (e.preventDefault(), onClose())}>
      <header className="row">
        <h2 id="connector-title" className="grow">
          Eigenen Connector hinzufügen
        </h2>
        <IconButton icon="close" label="Schließen" onClick={onClose} />
      </header>

      {!found ? (
        <form className="form" onSubmit={look}>
          <Field label="Name">
            <input className="ob-input" placeholder="z. B. Notion (sonst schlägt Eddie einen vor)" value={name} readOnly={!!fixedName} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Adresse des MCP-Servers">
            <input className="ob-input" type="url" required autoFocus placeholder="https://mcp.example.com/mcp" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
          <p className="ob-muted small">Verbinde nur Server, denen du traust: sie können lesen und handeln, wofür du sie freigibst.</p>
          {error && <p className="note danger">{error}</p>}
          <div className="row end">
            <button type="button" className="ob-btn" data-variant="ghost" onClick={onClose}>
              Abbrechen
            </button>
            <button className="ob-btn" data-variant="primary" disabled={busy}>
              {busy ? 'Prüfe …' : 'Weiter'}
            </button>
          </div>
        </form>
      ) : (
        <form className="form" onSubmit={add}>
          {!found.reachable && <p className="note">{found.detail} Du kannst die Anmeldung selbst wählen.</p>}
          <Field label="Name">
            <input className="ob-input" required value={name} readOnly={!!fixedName} onChange={(e) => setName(e.target.value)} />
          </Field>
          <p className="ob-muted small address">{found.url}</p>

          <fieldset className="choices">
            <legend>Anmeldung</legend>
            {AUTH.map(([id, label, hint]) => (
              <label key={id} className="choice">
                <input type="radio" name="auth" checked={auth === id} onChange={() => setAuth(id)} />
                <span className="grow">
                  <strong>{label}</strong>
                  <span className="ob-muted small block">{hint}</span>
                </span>
                {detected(found.auth === id)}
              </label>
            ))}
          </fieldset>

          {oauth && (
            <fieldset className="choices">
              <legend>OAuth-Client</legend>
              {CLIENT.map(([id, label, hint]) => (
                <label key={id} className="choice">
                  <input type="radio" name="client" checked={client === id} onChange={() => setClient(id)} />
                  <span className="grow">
                    <strong>{label}</strong>
                    <span className="ob-muted small block">{hint}</span>
                  </span>
                  {detected(found.client === id && (found.auth === 'oauth' || found.auth === 'ondemand'))}
                </label>
              ))}
            </fieldset>
          )}

          {oauth && client === 'own' && (
            <>
              <Field label="OAuth-Client-ID">
                <input className="ob-input" required autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} />
              </Field>
              <Field label="OAuth-Client-Secret (nur wenn der Dienst eines verlangt)">
                <input className="ob-input" type="password" autoComplete="off" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
              </Field>
              <div className="row redirect">
                <span className="grow">
                  <span className="ob-muted small block">Beim Dienst als Rückleitungsadresse eintragen</span>
                  <code>{found.redirect}</code>
                </span>
                <IconButton icon="copy" label="Rückleitungsadresse kopieren" onClick={() => void navigator.clipboard.writeText(found.redirect)} />
              </div>
            </>
          )}

          {auth === 'key' && (
            <>
              <Field label="API-Schlüssel">
                <input className="ob-input" type="password" required autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
              </Field>
              <div className="field">
                <span>Senden als</span>
                <Select label="Senden als" value={keyHeader} choices={KEY_HEADERS} onChange={(v) => setKeyHeader(v as McpKeyHeader)} />
              </div>
            </>
          )}

          {auth !== 'none' && (
            <section className="headers">
              <span className="ob-muted small">Request-Header (werden bei jeder Anfrage mitgeschickt)</span>
              {rows.map((r, i) => (
                <div key={r.id} className="header-row">
                  <Select label={`Name der Kopfzeile ${i + 1}`} value={r.choice} choices={[...HEADER_NAMES.map((n) => ({ value: n, label: n })), { value: OWN_NAME, label: 'Eigener Header …' }]} onChange={(choice) => change(r.id, { choice })} />
                  <IconButton icon="trash" label={`Kopfzeile ${i + 1} entfernen`} onClick={() => setRows((list) => list.filter((x) => x.id !== r.id))} />
                  {r.choice === OWN_NAME && <input className="ob-input wide" required placeholder="Name, z. B. x-tenant-id" aria-label={`Eigener Name der Kopfzeile ${i + 1}`} value={r.custom} onChange={(e) => change(r.id, { custom: e.target.value })} />}
                  <input className="ob-input wide" type="password" autoComplete="off" required={r.required} placeholder={r.choice === 'authorization' ? 'Ganzer Wert, z. B. Bearer …' : 'Wert'} aria-label={`Wert der Kopfzeile ${i + 1}`} value={r.value} onChange={(e) => change(r.id, { value: e.target.value })} />
                  <label className="check wide">
                    <input type="checkbox" checked={r.required} onChange={(e) => change(r.id, { required: e.target.checked })} /> Pflicht
                  </label>
                </div>
              ))}
              {rows.length < MAX_HEADERS && (
                <button type="button" className="ob-btn add" onClick={() => setRows((list) => [...list, { id: Date.now(), choice: OWN_NAME, custom: '', value: '', required: true }])}>
                  <Icon name="plus" /> Header hinzufügen
                </button>
              )}
            </section>
          )}

          <details className="advanced">
            <summary>Erweitert</summary>
            <div className="field">
              <span>Übertragung</span>
              <Select label="Übertragung" value={transport} choices={[{ value: 'http', label: 'Streamable HTTP' }, { value: 'sse', label: 'SSE (alt)' }]} onChange={(v) => setTransport(v as McpTransport)} />
            </div>
          </details>

          <p className="ob-muted small">Die Anmeldung lässt sich später nicht ändern. Dafür entfernst du die Verbindung und legst sie neu an.</p>
          {error && <p className="note danger">{error}</p>}
          <div className="row end">
            <button type="button" className="ob-btn" data-variant="ghost" onClick={() => (setFound(null), setError(null))}>
              Zurück
            </button>
            <button className="ob-btn" data-variant="primary" disabled={busy}>
              {busy ? 'Verbinde …' : 'Hinzufügen'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
