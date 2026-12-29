/** Eddie in der Claude-App: die private Leitung für Werkzeuge und Prüfung, mit nachgestelltem Claude-Programm. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { diagnose, type Launch } from '../src/claude-app.ts';
import { FakeRunner, startApp } from './helpers.ts';

function fakeClaude() {
  const runs: { args: string[]; env: Record<string, string>; cwd: string; child: any }[] = [];
  const launch: Launch = (_command, args, options) => {
    const child: any = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.kill = () => {
      child.exitCode = 0;
      setImmediate(() => child.emit('close'));
    };
    runs.push({ args, env: options.env as Record<string, string>, cwd: String(options.cwd), child });
    setImmediate(() => child.stdout.write('\x1b[1mRemote Control\x1b[0m https://claude.ai/code?environment=x\n'));
    return child;
  };
  return { runs, launch };
}

async function until(what: string, check: () => unknown, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Nicht eingetreten: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('Claude-App: Werkzeuge und Prüfung nur mit Schlüssel, Dateien und Befehle gesperrt', async () => {
  const claude = fakeClaude();
  const { app, home } = await startApp({ runner: new FakeRunner(), launch: claude.launch });
  const asked: string[] = [];
  app.approvals.on('new', (a) => (asked.push(a.tool), setImmediate(() => app.approvals.answer(a.id, false))));

  await app.claudeApp.apply(true);
  await until('läuft', () => app.claudeApp.status().state === 'running');
  const run = claude.runs[0]!;
  assert.deepEqual(run.args.slice(0, 3), ['remote-control', '--name', 'Eddie']);
  assert.ok(run.args.includes('dontAsk'));
  assert.equal(run.cwd, join(home, 'claude-app'));
  assert.equal(run.env.ANTHROPIC_API_KEY, undefined);
  const url = run.env.EDDIE_CLAUDEAPP_URL!;
  const token = run.env.EDDIE_CLAUDEAPP_TOKEN!;

  const file = (name: string) => readFileSync(join(home, 'claude-app', name), 'utf8');
  for (const name of ['CLAUDE.md', '.mcp.json', 'einstellungen.json']) assert.ok(!file(name).includes(token), `${name} enthält den Schlüssel`);
  assert.match(file('CLAUDE.md'), /Du bist Eddie/);
  assert.doesNotMatch(file('CLAUDE.md'), /Heute ist der/);
  const settings = JSON.parse(file('einstellungen.json'));
  for (const tool of ['Bash', 'PowerShell', 'Read', 'Write', 'Edit']) assert.ok(settings.permissions.deny.includes(tool), tool);

  // Werkzeuge: wie im Chat, über MCP
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  const tools = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(tools.includes('brain_write') && tools.includes('reminder_set'), tools.join(', '));
  await client.callTool({ name: 'brain_write', arguments: { path: 'projekte/aus-der-app.md', content: '# Aus der App\n' } });
  assert.match(app.brain.read('projekte/aus-der-app.md'), /Aus der App/);
  await client.close();

  const post = (path: string, body: object, headers: Record<string, string> = { authorization: `Bearer ${token}` }) => fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post('/hook', {}, {})).status, 401);
  assert.equal((await post('/hook', {}, { authorization: 'Bearer falsch' })).status, 401);
  assert.equal((await post('/hook', {}, { authorization: `Bearer ${token}`, origin: 'https://example.org' })).status, 401);
  assert.equal((await post('/mcp', {}, {})).status, 401);

  const decide = async (tool_name: string, tool_input: object) => (await (await post('/hook', { hook_event_name: 'PreToolUse', tool_name, tool_input })).json()).hookSpecificOutput.permissionDecision;
  assert.equal(await decide('mcp__eddie__brain_read', { path: 'x.md' }), 'allow');
  assert.equal(await decide('Read', { file_path: join(home, 'settings.json') }), 'deny');
  assert.equal(await decide('Write', { file_path: join(home, 'claude-app', 'einstellungen.json') }), 'deny');
  assert.deepEqual(asked, []);
  // Fremdes, das etwas verändert, fragt den Menschen; sein Nein gilt
  assert.equal(await decide('mcp__gmail__send_message', { to: 'jemand' }), 'deny');
  assert.deepEqual(asked, ['mcp__gmail__send_message']);
  const time = await (await post('/hook', { hook_event_name: 'UserPromptSubmit', prompt: 'hi' })).json();
  assert.match(time.hookSpecificOutput.additionalContext, /ISO \d{4}-/);

  await app.claudeApp.apply(false);
  assert.equal(app.claudeApp.status().state, 'off');
  assert.equal(run.child.exitCode, 0, 'der Prozess ist beendet');
  await assert.rejects(post('/hook', {}), 'die Leitung ist zu');
});

test('Claude-App: sagt, was der Mensch noch tun muss', async () => {
  const claude = fakeClaude();
  const { app } = await startApp({ runner: new FakeRunner(), launch: claude.launch });
  await app.claudeApp.apply(true);
  const { child } = claude.runs[0]!;
  child.stderr.write('Error: Workspace not trusted. Run claude in this directory first.\n');
  await new Promise((r) => setImmediate(r));
  child.exitCode = 1;
  child.emit('close');
  assert.equal(app.claudeApp.status().state, 'setup');
  assert.match(app.claudeApp.status().command, /remote-control --name Eddie/);
  assert.equal(diagnose('You must log in with claude.ai to use Remote Control').state, 'setup');
  assert.equal(diagnose('getaddrinfo ENOTFOUND api.anthropic.com').state, 'error');
});
