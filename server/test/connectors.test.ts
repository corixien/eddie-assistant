/** Die Anmeldearten eigener Verbindungen, je gegen einen kleinen Anbieter auf diesem Rechner. */
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { externalServers } from '../src/chat.ts';
import { Config, paths } from '../src/config.ts';
import { Extensions } from '../src/extensions/index.ts';
import { CLIENT_METADATA_URL } from '../src/extensions/oauth.ts';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'eddie-con-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = new Config(paths(dir));
  const ext = new Extensions({ config, port: () => 4517 });
  t.after(() => ext.close());
  // welche Anmeldeseiten die App öffnen würde
  const opened: URL[] = [];
  const signIn = async (name: string) => void opened.push(new URL((await ext.login(name)).url));
  return { config, ext, opened, signIn };
}

interface Options {
  /** ohne Anmeldung erreichbar */
  open?: boolean;
  /** Beschreibung der geschützten Ressource vorhanden (auch wenn offen) */
  resource?: boolean;
  cimd?: boolean;
  /** statt OAuth: diese Kopfzeile verlangen */
  key?: [string, string];
}

async function provider(t: TestContext, options: Options = {}) {
  let base = '';
  const seen: { path: string; headers: IncomingMessage['headers']; form?: URLSearchParams }[] = [];
  const sse = new Map<string, SSEServerTransport>();
  const read = (request: IncomingMessage) =>
    new Promise<string>((done) => {
      let text = '';
      request.on('data', (c) => (text += c));
      request.on('end', () => done(text));
    });
  const tools = () => {
    const mcp = new McpServer({ name: 'Demo Dienst', version: '1' });
    mcp.registerTool('list_things', { description: 'Dinge auflisten' }, async () => ({ content: [{ type: 'text', text: 'nichts' }] }));
    return mcp;
  };
  const oauth = !options.open && !options.key;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, base);
    const entry: (typeof seen)[number] = { path: url.pathname, headers: request.headers };
    seen.push(entry);
    const json = (status: number, data: unknown, headers: Record<string, string> = {}) => (response.writeHead(status, { 'content-type': 'application/json', ...headers }), response.end(JSON.stringify(data)));
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return oauth || options.resource ? json(200, { resource: `${base}/mcp`, authorization_servers: [base] }) : json(404, {});
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      if (!oauth && !options.resource) return json(404, {});
      return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'], ...(options.cimd ? { client_id_metadata_document_supported: true } : {}) });
    }
    if (url.pathname === '/register') return json(201, { ...JSON.parse(await read(request)), client_id: 'registriert-1' });
    if (url.pathname === '/token') {
      entry.form = new URLSearchParams(await read(request));
      return json(200, { access_token: 'token-1', token_type: 'Bearer', expires_in: 3600 });
    }
    if (url.pathname === '/sse') {
      const transport = new SSEServerTransport('/messages', response);
      sse.set(transport.sessionId, transport);
      return void (await tools().connect(transport));
    }
    if (url.pathname === '/messages') return void (await sse.get(url.searchParams.get('sessionId')!)!.handlePostMessage(request, response));
    if (url.pathname !== '/mcp') return json(404, {});
    if (options.key && request.headers[options.key[0]] !== options.key[1]) return json(401, { error: 'invalid_token' });
    if (oauth && !request.headers.authorization?.startsWith('Bearer token-')) return json(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
    if (request.method !== 'POST') return json(405, {});
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await tools().connect(transport);
    await transport.handleRequest(request, response, JSON.parse(await read(request)));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  t.after(() => (server.closeAllConnections(), server.close()));
  return { base, url: `${base}/mcp`, seen };
}

test('Anklopfen erkennt, wie sich eine Adresse anmeldet', async (t) => {
  const { ext, config } = setup(t);
  const probe = async (options: Options) => ext.probe((await provider(t, options)).url);

  const locked = await probe({});
  assert.deepEqual([locked.reachable, locked.auth, locked.client, locked.transport], [true, 'oauth', 'dcr', 'http']);
  assert.equal(locked.redirect, 'http://localhost:4517/oauth/callback');
  assert.equal((await probe({ cimd: true })).client, 'cimd');
  assert.equal((await probe({ key: ['x-api-key', 'geheim'] })).auth, 'key');
  const open = await probe({ open: true });
  assert.deepEqual([open.auth, open.name], ['none', 'demo-dienst']);
  assert.equal((await probe({ open: true, resource: true })).auth, 'ondemand');

  const gone = await ext.probe('https://127.0.0.1:1/mcp');
  assert.equal(gone.reachable, false);
  assert.ok(gone.detail);
  await assert.rejects(ext.probe('http://example.com/mcp'), /https/);
  assert.deepEqual(config.value.mcpServers, {}, 'Anklopfen legt nichts an');
});

test('API-Schlüssel und eigene Kopfzeilen: im geschützten Ordner, bei jeder Anfrage dabei', async (t) => {
  const { ext, config } = setup(t);
  const { url, seen } = await provider(t, { key: ['x-api-key', 'geheim-1'] });

  const added = await ext.add({ name: 'Schlüssel', url, auth: 'key', apiKey: 'geheim-1', keyHeader: 'x-api-key', headers: [{ name: 'x-route', value: 'nord', required: true }, { name: 'x-leer', value: '', required: false }] });
  assert.deepEqual([added.state, added.tools, added.auth, added.signedIn], ['ready', 1, 'key', false]);
  const call = seen.findLast((r) => r.path === '/mcp')!;
  assert.equal(call.headers['x-route'], 'nord');
  assert.equal(call.headers['x-leer'], undefined);
  assert.equal(call.headers.authorization, undefined);
  assert.doesNotMatch(JSON.stringify(config.value), /geheim-1|nord/, 'nicht in den Einstellungen');
  const run = externalServers(await ext.servers())[added.name] as { headers: Record<string, string> };
  assert.deepEqual(run.headers, { 'x-api-key': 'geheim-1', 'x-route': 'nord' });
  await assert.rejects(ext.login(added.name), /ohne Anmeldung/);

  const wrong = await ext.add({ name: 'Falsch', url, auth: 'key', apiKey: 'falsch' });
  assert.deepEqual([wrong.state, wrong.detail], ['error', 'Der Server lehnt den Schlüssel ab']);
});

test('Kopfzeilen werden geprüft, bevor etwas gespeichert wird', async (t) => {
  const { ext, config } = setup(t);
  const url = 'https://example.invalid/mcp';
  const header = (name: string, value = 'x', required = false) => ({ name, value, required });
  const add = (more: Record<string, unknown>) => ext.add({ name: 'x', url, auth: 'oauth', ...more });

  await assert.rejects(add({ headers: [header('Authorization')] }), /OAuth/);
  await assert.rejects(add({ headers: ['a', 'b', 'c', 'd', 'e'].map((n) => header(n)) }), /Höchstens 4/);
  await assert.rejects(add({ headers: [header('x y')] }), /kein gültiger Name/);
  await assert.rejects(add({ headers: [header('host')] }), /setzt Eddie selbst/);
  await assert.rejects(add({ headers: [header('x-a', 'eins\r\nx-b: zwei')] }), /geht so nicht/);
  await assert.rejects(add({ headers: [header('x-a', '', true)] }), /fehlt der Wert/);
  await assert.rejects(add({ auth: 'key' }), /API-Schlüssel/);
  await assert.rejects(add({ client: 'own' }), /Client-ID/);
  assert.deepEqual(config.value.mcpServers, {});
});

test('eigener OAuth-Client: keine Registrierung, Client-ID und Secret gehen an den Anbieter', async (t) => {
  const { ext, config, opened, signIn } = setup(t);
  const { url, seen } = await provider(t);

  const added = await ext.add({ name: 'Eigen', url, auth: 'oauth', client: 'own', clientId: 'mein-client', clientSecret: 'mein-geheimnis' });
  assert.equal(added.state, 'login');
  await signIn(added.name);
  assert.equal(opened[0]!.searchParams.get('client_id'), 'mein-client');
  await ext.callback(new URLSearchParams({ state: opened[0]!.searchParams.get('state')!, code: 'code-1' }));
  const token = seen.find((r) => r.path === '/token')!;
  assert.equal(token.headers.authorization, `Basic ${Buffer.from('mein-client:mein-geheimnis').toString('base64')}`);
  assert.equal(seen.some((r) => r.path === '/register'), false);
  assert.doesNotMatch(JSON.stringify(config.value), /mein-geheimnis/);

  const info = ext.installed().servers[0]!;
  assert.deepEqual([info.state, info.signedIn], ['ready', true]);
  assert.deepEqual([ext.logout(info.name).state, ext.installed().servers[0]!.signedIn], ['login', false]);
  assert.deepEqual(Object.keys(await ext.servers()), [], 'abgemeldet nicht im Lauf');
  // die eingetragenen Daten bleiben für die nächste Anmeldung
  await signIn(info.name);
  assert.equal(opened.at(-1)!.searchParams.get('client_id'), 'mein-client');
});

test('veröffentlichte Kennung statt Registrierung, wenn der Anbieter das kann', async (t) => {
  const { ext, opened, signIn } = setup(t);
  const { url, seen } = await provider(t, { cimd: true });
  await ext.add({ name: 'Cimd', url, auth: 'oauth', client: 'cimd' });
  await signIn('cimd');
  assert.equal(opened[0]!.searchParams.get('client_id'), CLIENT_METADATA_URL);
  assert.equal(seen.some((r) => r.path === '/register'), false);

  await ext.add({ name: 'Dcr', url, auth: 'oauth', client: 'dcr' });
  await signIn('dcr');
  assert.equal(opened[1]!.searchParams.get('client_id'), 'registriert-1');

  const published = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'oauth', 'client.json'), 'utf8'));
  assert.equal(published.client_id, CLIENT_METADATA_URL);
  assert.ok(published.redirect_uris.includes(opened[0]!.searchParams.get('redirect_uri')));
});

test('fehlt nur das /mcp hinter der Adresse, wird es ergänzt', async (t) => {
  const { ext, config } = setup(t);
  const { base, url } = await provider(t, { open: true });
  const added = await ext.add({ name: 'Kurz', url: `${base}/`, auth: 'none' });
  assert.deepEqual([added.state, added.tools, added.target], ['ready', 1, url]);
  assert.equal((config.value.mcpServers[added.name] as { url: string }).url, url);
});

test('bei Bedarf anmelden: erst ohne, und der alte SSE-Weg', async (t) => {
  const { ext } = setup(t);
  const open = await provider(t, { open: true, resource: true });
  const lazy = await ext.add({ name: 'Später', url: open.url, auth: 'ondemand' });
  assert.deepEqual([lazy.state, lazy.tools], ['ready', 1]);
  assert.deepEqual(Object.keys(await ext.servers()), [lazy.name]);

  const old = await ext.add({ name: 'Alt', url: `${open.base}/sse`, auth: 'none', headers: [{ name: 'x-route', value: 'nord', required: false }] });
  assert.deepEqual([old.state, old.tools], ['ready', 1]);
  assert.equal((externalServers(await ext.servers())[old.name] as { type: string }).type, 'sse');
  assert.equal(open.seen.find((r) => r.path === '/sse')!.headers['x-route'], undefined, '„ohne Anmeldung“ nimmt nichts mit');
});
