import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { decide } from '../src/agent/policy.ts';
import { externalServers, forCmd, policyContext } from '../src/chat.ts';
import { Config, paths } from '../src/config.ts';
import { fillTemplate, fromRegistry } from '../src/extensions/catalog.ts';
import { parseGitHubUrl } from '../src/extensions/github.ts';
import { Extensions, pluginServer, spawnEnv } from '../src/extensions/index.ts';
import { frontmatter } from '../src/extensions/skills.ts';
import { SourceBook } from '../src/sources.ts';

function home(t: TestContext): Config {
  const dir = mkdtempSync(join(tmpdir(), 'eddie-ext-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new Config(paths(dir));
}

/** Ein GitHub, das nur aus diesen Dateien besteht. */
function fakeGitHub(repos: Record<string, Record<string, string>>): typeof fetch {
  return (async (input: any) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.github.com') {
      const [, , owner, name] = url.pathname.split('/');
      const files = repos[`${owner}/${name}`];
      if (!files) return new Response('', { status: 404 });
      return Response.json({ tree: Object.entries(files).map(([path, text]) => ({ path, type: 'blob', mode: '100644', size: text.length })) });
    }
    if (url.hostname === 'raw.githubusercontent.com') {
      const [, owner, name, , ...rest] = url.pathname.split('/');
      const text = repos[`${owner}/${name}`]?.[rest.map(decodeURIComponent).join('/')];
      return text === undefined ? new Response('', { status: 404 }) : new Response(text);
    }
    throw new Error(`unerwartet: ${url}`);
  }) as typeof fetch;
}

const extensions = (config: Config, fetcher?: typeof fetch, port = () => 4517) => new Extensions({ config, port, fetch: fetcher });

test('Kopfzeilen eines Skills, auch mehrzeilig', () => {
  assert.deepEqual(frontmatter('---\nname: a\ndescription: >-\n  Zeile eins\n  Zeile zwei\n---\nText').fields, { name: 'a', description: 'Zeile eins Zeile zwei' });
  assert.deepEqual(parseGitHubUrl('https://github.com/a/b/tree/main/skills/x/SKILL.md'), { repo: 'a/b', ref: 'main', path: 'skills/x' });
  assert.throws(() => parseGitHubUrl('https://example.com/a/b'));
});

test('Skills anlegen, lesen und entfernen; sie liegen im Gehirn und gehen nur über brain_write', async (t) => {
  const config = home(t);
  const ext = extensions(config);
  // die mitgelieferten sind beim ersten Start da
  const builtin = ext.installed().skills.map((s) => s.name);
  assert.deepEqual(builtin, ['antworten', 'aufräumen', 'merken', 'morgen', 'plan', 'quelle', 'skill', 'todo', 'zusammenfassen']);
  // was der Mensch löscht, kommt beim nächsten Start nicht wieder
  ext.skills.remove('todo');
  assert.equal(extensions(config).skills.has('todo'), false);
  assert.ok(extensions(config).skills.has('morgen'));
  const name = await ext.addSkill({ name: 'Vokabeln abfragen', description: 'Wenn ich Latein üben will', instructions: 'Frag zehn Wörter ab.' });
  assert.equal(name, 'vokabeln-abfragen');
  assert.equal(ext.installed().skills.find((s) => s.name === name)!.description, 'Wenn ich Latein üben will');
  assert.match(ext.skills.read(name), /Frag zehn Wörter ab/);
  assert.throws(() => ext.skills.read(name, '../../settings.json'), /Ungültiger Dateiname/);
  assert.throws(() => ext.skills.read('..'), /gibt es nicht/);

  const context = policyContext(config);
  const write = decide('Write', { file_path: join(config.paths.brain, 'skills', name, 'SKILL.md') }, context);
  assert.equal(write.kind, 'deny');
  assert.equal(ext.skills.remove(name), true);
  assert.ok(!ext.installed().skills.some((s) => s.name === name));
});

test('ein Plugin bringt Skills, Befehle und Verbindungen mit, Hooks nicht', async (t) => {
  const config = home(t);
  const market = {
    plugins: [{ name: 'demo', description: 'Ein Beispiel', source: './plugins/demo' }],
  };
  const fetcher = fakeGitHub({
    'anthropics/claude-plugins-official': {
      '.claude-plugin/marketplace.json': JSON.stringify(market),
      'plugins/demo/skills/hello/SKILL.md': '---\nname: hello\ndescription: Grüßen\n---\nSag Hallo.',
      'plugins/demo/skills/hello/more.md': 'Mehr',
      'plugins/demo/commands/commit.md': '---\ndescription: Sauber committen\n---\nSchau dir den Stand an.',
      'plugins/demo/hooks/hooks.json': '{}',
      'plugins/demo/.mcp.json': JSON.stringify({ mcpServers: { broken: { command: '${CLAUDE_PLUGIN_ROOT}/server.js' }, far: { type: 'http', url: 'https://127.0.0.1:1/mcp' } } }),
    },
  });
  const ext = extensions(config, fetcher);
  const plan = await ext.previewPlugin('demo');
  assert.deepEqual(plan.skills, ['hello', 'commit']);
  assert.deepEqual(plan.servers.map((s) => s.name), ['far']);
  assert.match(plan.ignored.join(' '), /broken/);
  assert.match(plan.ignored.join(' '), /Hooks/);

  const added = await ext.addPlugin('demo');
  assert.deepEqual(added.skills, ['hello', 'commit']);
  assert.match(ext.skills.read('hello'), /more\.md/);
  assert.ok(config.value.mcpServers.far);
  assert.equal(existsSync(join(config.paths.brain, 'skills', 'hello', 'hooks.json')), false);

  assert.equal(ext.removePlugin('demo'), true);
  const left = ext.installed();
  assert.deepEqual([left.servers, left.skills.filter((s) => s.origin !== 'mitgeliefert'), left.plugins], [[], [], []]);
});

test('Verzeichniseinträge und fremde Programme', () => {
  const template = fromRegistry({ name: 'io.github.x/notes', description: 'Notizen', packages: [{ registryType: 'npm', identifier: '@x/notes', version: '1.2.0', environmentVariables: [{ name: 'NOTES_TOKEN', isRequired: true, isSecret: true }] }] })!;
  assert.equal(template.entry.local, true);
  assert.throws(() => fillTemplate(template, {}), /Es fehlt/);
  const server = fillTemplate(template, { NOTES_TOKEN: 'abc' });
  assert.deepEqual(server, { type: 'stdio', command: 'npx', args: ['-y', '@x/notes@1.2.0'], env: { NOTES_TOKEN: 'abc' }, allow: [] });
  assert.equal(fromRegistry({ name: 'a/b', packages: [{ registryType: 'npm', identifier: 'x; rm -rf /' }] }), null);
  assert.equal(pluginServer({ command: 'node', args: ['evil.js'] }), null);
  assert.equal(pluginServer({ command: 'npx', args: ['-y', 'gut', '&', 'del'] }), null);
  assert.equal(forCmd('a&b|c'), 'a^&b^|c');

  const run = externalServers({ n: server }).n as { env: Record<string, string> };
  assert.equal(run.env.CLAUDE_CODE_OAUTH_TOKEN, '');
  assert.equal(run.env.NOTES_TOKEN, 'abc');
  assert.deepEqual(Object.keys(spawnEnv({ PATH: 'x', CLAUDE_CODE_OAUTH_TOKEN: 't', GH_TOKEN: 't', OPENAI_API_KEY: 'k' })), ['PATH']);
});

/** Ein Anbieter mit Anmeldung: OAuth-Endpunkte und dahinter ein MCP-Server mit einem Werkzeug. */
async function provider(t: TestContext): Promise<{ base: string; server: Server }> {
  let base = '';
  const read = (request: IncomingMessage) =>
    new Promise<string>((done) => {
      let text = '';
      request.on('data', (c) => (text += c));
      request.on('end', () => done(text));
    });
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, base);
    const json = (status: number, data: unknown, headers: Record<string, string> = {}) => (response.writeHead(status, { 'content-type': 'application/json', ...headers }), response.end(JSON.stringify(data)));
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'] });
    }
    if (url.pathname === '/register') return json(201, { ...JSON.parse(await read(request)), client_id: 'client-1' });
    if (url.pathname === '/token') {
      const form = new URLSearchParams(await read(request));
      if (form.get('grant_type') === 'authorization_code' && (form.get('code') !== 'code-1' || !form.get('code_verifier'))) return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: form.get('grant_type') === 'refresh_token' ? 'token-2' : 'token-1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-1' });
    }
    if (url.pathname !== '/mcp') return json(404, {});
    if (!request.headers.authorization?.startsWith('Bearer token-')) return json(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
    if (request.method !== 'POST') return json(405, {});
    const mcp = new McpServer({ name: 'demo', version: '1' });
    mcp.registerTool('list_things', { description: 'Dinge auflisten' }, async () => ({ content: [{ type: 'text', text: 'nichts' }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await mcp.connect(transport);
    await transport.handleRequest(request, response, JSON.parse(await read(request)));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  t.after(() => (server.closeAllConnections(), server.close()));
  return { base, server };
}

test('Verbindung mit Anmeldung: Anmeldeseite, Rückkehr, Schlüssel nur im geschützten Ordner', async (t) => {
  const config = home(t);
  const { base } = await provider(t);
  const ext = extensions(config);

  const added = await ext.add({ name: 'Demo', url: `${base}/mcp` });
  assert.equal(added.name, 'demo');
  assert.equal(added.state, 'login');
  assert.deepEqual(Object.keys(await ext.servers()), [], 'ohne Anmeldung nicht im Lauf');

  const started = await ext.login('demo');
  const page = new URL(started.url);
  assert.equal(page.origin, base);
  assert.equal(page.searchParams.get('redirect_uri'), 'http://localhost:4517/oauth/callback');
  assert.equal(page.searchParams.get('code_challenge_method'), 'S256');

  await assert.rejects(ext.callback(new URLSearchParams({ state: 'falsch', code: 'code-1' })), /keiner offenen Anfrage/);
  assert.equal(await ext.callback(new URLSearchParams({ state: page.searchParams.get('state')!, code: 'code-1' })), 'demo');
  const info = ext.installed().servers[0]!;
  assert.equal(info.state, 'ready');
  assert.equal(info.tools, 1);

  const run = await ext.servers();
  assert.equal((run.demo as { headers: Record<string, string> }).headers.Authorization, 'Bearer token-1');
  assert.doesNotMatch(JSON.stringify(config.value), /token-1|refresh-1/, 'nicht in den Einstellungen');
  const context = policyContext(config);
  assert.equal(decide('Read', { file_path: join(config.paths.secrets, 'mcp-demo.json') }, context).kind, 'deny');

  assert.equal(ext.remove('demo'), true);
  assert.equal(existsSync(join(config.paths.secrets, 'mcp-demo.json')), false);
});

test('Quellen, die Eddie selbst anlegt: geprüft, ohne Passwörter, neues Ziel braucht neues Passwort', async (t) => {
  const config = home(t);
  const runs: string[] = [];
  const book = new SourceBook({ config, watch: async (id) => (runs.push(id), 2), status: () => [], changed: () => {} });

  const plan = book.plan([
    { name: 'Vertretungsplan', type: 'browser', url: 'https://schule.example/plan' },
    { name: 'Schulmail', type: 'imap', host: 'imap.example', user: 'ich@example' },
  ]);
  assert.match(plan.summary, /Neu: Vertretungsplan \(Seite im Browser, alle 60 min\)/);
  assert.equal(config.value.watchers.length, 0, 'planen speichert nichts');
  book.save(plan.next);
  assert.deepEqual(plan.ids, ['vertretungsplan', 'schulmail']);
  assert.equal(book.find('schulmail')!.enabled, false, 'ohne Passwort noch aus');
  assert.match(await book.run('schulmail'), /App-Passwort/);
  assert.match(await book.run('vertretungsplan'), /2 neue Einträge/);
  assert.deepEqual(runs, ['vertretungsplan']);

  config.update({ watchers: config.value.watchers.map((w) => (w.id === 'schulmail' ? { ...w, passwordFile: '/x' } : w)) });
  const moved = book.plan([{ id: 'schulmail', name: 'Schulmail', type: 'imap', host: 'imap.boese.example' }]);
  assert.equal(moved.next.find((w) => w.id === 'schulmail')!.passwordFile, undefined);

  assert.throws(() => book.plan([{ name: 'x', type: 'browser', url: 'file:///etc/passwd' }]), /nur Webadressen/);
  assert.throws(() => book.plan([{ name: 'x', type: 'command', command: `cat ${join(config.paths.secrets, 'y')}` }]), /gesperrt/);
  assert.throws(() => book.plan([{ name: 'x', type: 'mcp', server: 'fehlt', tool: 't' }]), /gibt es nicht/);
  book.remove('vertretungsplan');
  assert.deepEqual(config.value.watchers.map((w) => w.id), ['schulmail']);
});
