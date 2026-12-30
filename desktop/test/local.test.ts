/** „Claude Code“ am PC und „Fragen“ ohne Netz: Gespräche, Verlauf, Rechte und Adressen. */
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { forbiddenPaths, type PolicyContext } from '../../server/src/agent/policy.ts';
import { tempDir } from '../../server/test/helpers.ts';
import { judge, LocalClaude, NEW_AFTER, preview, stepOf, type LocalDeps } from '../src/main/local-claude.ts';
import { appLink, CLAUDE, isSignIn, newChat } from '../src/main/quick-urls.ts';

const SESSION = '11111111-2222-3333-4444-555555555555';
const deps: LocalDeps = { pc: async () => ({ text: 'ok' }), approve: async () => false, model: 'test', executable: null, eddieHome: join(tempDir(), 'eddie'), secrets: [] };
const SHELL = process.platform === 'win32' ? 'PowerShell' : 'Bash';
const BASE = [SHELL, 'Read', 'Glob', 'Grep', 'Edit', 'Write', 'WebSearch'];

test('Claude Code: Folgefrage im selben Gespräch, nach der Pause ein neues, der Verlauf bleibt', async () => {
  const dir = tempDir();
  const seen: any[] = [];
  const run = ((call: any) =>
    (async function* () {
      seen.push(call);
      yield { type: 'result', subtype: 'success', is_error: false, result: `Antwort auf ${call.prompt}`, session_id: SESSION };
    })()) as any;
  const open = () => new LocalClaude(join(dir, 'chats.json'), join(dir, 'arbeit'), () => {}, run);
  const chats = open();

  await chats.send('Erste', deps);
  await chats.send('Zweite', deps);
  assert.equal(seen[1].options.resume, SESSION);
  assert.deepEqual(chats.view().chat!.messages.map((m) => m.text), ['Erste', 'Antwort auf Erste', 'Zweite', 'Antwort auf Zweite']);
  assert.match(chats.transcript(), /^Ich: Erste\n\nClaude: Antwort auf Erste/);

  assert.equal(chats.view(Date.now() + NEW_AFTER + 1000).chat, null, 'nach der Pause');
  await chats.send('Dritte', deps);
  assert.equal(seen[2].options.resume, undefined, 'ohne die Vorgeschichte');
  assert.equal(chats.view().history.length, 2);

  // den PC bedient er nur auf Wunsch, und dann liest er keine fremden Seiten
  assert.deepEqual(seen[2].options.tools, [...BASE, 'WebFetch']);
  assert.deepEqual(seen[2].options.settingSources, []);
  assert.equal(seen[2].options.strictMcpConfig, true);
  assert.deepEqual(Object.keys(seen[2].options.mcpServers), []);
  chats.setPc(true);
  await chats.send('Vierte', deps);
  assert.deepEqual(seen[3].options.tools, BASE);
  assert.deepEqual(Object.keys(seen[3].options.mcpServers), ['pc']);
  chats.fresh();
  assert.equal(chats.view().pc, false);

  assert.equal(open().view().history.length, 2, 'über einen Neustart');
  chats.remove(chats.view().history[0]!.id);
  assert.equal(chats.view().history.length, 1);
});

test('Claude Code: ein Fehler steht im Gespräch und die nächste Frage geht wieder', async () => {
  const dir = tempDir();
  const run = (() =>
    (async function* () {
      yield { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' };
    })()) as any;
  const chats = new LocalClaude(join(dir, 'chats.json'), dir, () => {}, run);
  await chats.send('Hallo', deps);
  const view = chats.view();
  assert.equal(view.busy, false);
  assert.equal(view.chat!.messages.at(-1)!.role, 'system');
  assert.match(view.chat!.messages.at(-1)!.text, /nicht angemeldet/);
});

/** Wie in der App: dieselbe Prüfung wie bei Eddie, mit dem Arbeitsordner als einzigem freien Ort zum Schreiben. */
function context(dir: string): PolicyContext {
  const home = join(dir, 'eddie');
  return { shell: 'ask', allowRules: [], home, work: join(dir, 'arbeit'), brain: join(home, 'brain'), forbidden: forbiddenPaths(home, [home, join(dir, 'browser')]), mcpAllow: {} };
}

test('Claude Code: Lesen geht durch, Ändern fragt, Zugangsdaten bleiben gesperrt', () => {
  const dir = tempDir();
  const ctx = context(dir);
  const kind = (name: string, input: Record<string, unknown>) => judge(name, input, ctx, new Set(['docs.example.com'])).kind;

  assert.equal(kind('Read', { file_path: join(dir, 'notiz.txt') }), 'allow');
  assert.equal(kind('Write', { file_path: join(ctx.work, 'x.txt') }), 'allow');
  assert.equal(kind('Write', { file_path: join(homedir(), 'x.txt') }), 'ask');
  assert.equal(kind('Edit', { file_path: join(dir, 'x.txt') }), 'ask');

  // Eddies Daten, Browserprofile und Zugänge: weder lesen noch schreiben
  assert.equal(kind('Read', { file_path: join(ctx.home, 'brain', 'ich.md') }), 'deny');
  assert.equal(kind('Read', { file_path: join(dir, 'browser', 'Cookies') }), 'deny');
  assert.equal(kind('Edit', { file_path: join(homedir(), '.claude', 'settings.json') }), 'deny');
  assert.equal(kind('Read', { file_path: join(homedir(), '.ssh', 'id_ed25519') }), 'deny');
  assert.equal(kind('Grep', { pattern: 'x', path: dir }), 'deny', 'die Suche schlösse gesperrte Ordner ein');

  // Dateien, die meist Schlüssel enthalten, nur mit Rückfrage
  assert.equal(kind('Read', { file_path: join(dir, 'app', '.env') }), 'ask');
  assert.equal(kind('Read', { file_path: join(dir, 'app', 'server.pem') }), 'ask');
  assert.equal(kind('Grep', { pattern: 'password', path: join(dir, 'app') }), 'ask');

  // fremde Seiten: beim ersten Mal fragen
  assert.equal(kind('WebFetch', { url: 'https://docs.example.com/a' }), 'allow');
  assert.equal(kind('WebFetch', { url: 'https://anders.example.org/' }), 'ask');
  assert.equal(kind('WebFetch', { url: 'http://192.168.0.1/' }), 'ask');
  assert.equal(kind('WebSearch', { query: 'x' }), 'allow');
  assert.equal(kind('Agent', {}), 'deny', 'mehr Werkzeuge gibt es nicht');
});

test('Claude Code: Zustand abfragen geht durch, alles andere fragt', { skip: process.platform !== 'win32' }, () => {
  const ctx = context(tempDir());
  const kind = (command: string) => judge('PowerShell', { command }, ctx, new Set()).kind;

  for (const command of ['Get-Volume', 'Get-Service | Sort-Object Status', 'Get-NetIPConfiguration', 'Get-ComputerInfo | Select-Object OsName, CsTotalPhysicalMemory']) assert.equal(kind(command), 'allow', command);
  for (const command of ['Get-Service -ComputerName anderswo', 'Get-CimInstance Win32_Environment', 'Stop-Service spooler', 'Get-Volume; Remove-Item x', 'Get-Command $(whoami)', 'winget install x', 'Set-TimeZone UTC', 'Get-Content C:\\Windows\\win.ini']) assert.equal(kind(command), 'ask', command);
  assert.equal(kind('Get-Content $env:APPDATA\\dev.voiceo.app\\settings.json'), 'deny');
});

test('Claude Code: die Schritte stehen im Gespräch, Ablehnungen auch; Abbrechen erledigt die Rückfrage', async () => {
  const dir = tempDir();
  const asked: string[] = [];
  let release!: () => void;
  const waiting = new Promise<void>((done) => (release = done));
  let aborted = false;
  const run = ((call: any) =>
    (async function* () {
      const hook = call.options.hooks.PreToolUse[0].hooks[0];
      const use = (id: string, name: string, input: unknown) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } });
      yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Ich sehe nach.' }] }, session_id: SESSION };
      yield use('a', 'Read', { file_path: join(dir, 'a.txt') });
      await hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(dir, 'a.txt') } }, 'a');
      yield use('b', 'Edit', { file_path: join(dir, 'a.txt'), old_string: 'alt', new_string: 'neu' });
      const answer = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(dir, 'a.txt'), old_string: 'alt', new_string: 'neu' } }, 'b');
      assert.equal(answer.hookSpecificOutput.permissionDecision, 'deny');
      release();
      await new Promise<void>((done) => call.options.abortController.signal.addEventListener('abort', () => done()));
      aborted = true;
      throw new Error('aborted');
    })()) as any;
  const chats = new LocalClaude(join(dir, 'chats.json'), join(dir, 'arbeit'), () => {}, run);
  const sending = chats.send('Ändere das', { ...deps, eddieHome: join(dir, 'eddie'), approve: async (title, detail) => (asked.push(`${title}\n${detail}`), false) });
  await waiting;
  assert.equal(chats.view().busy, true);
  chats.stop();
  await sending;
  assert.equal(aborted, true);
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /^Claude Code: Datei ändern\?\n.*a\.txt\n\nVorher:\nalt\n\nNachher:\nneu$/s);
  assert.deepEqual(chats.view().chat!.messages.map((m) => [m.role, m.kind ?? '', m.text.replace(dir, '…')]), [
    ['user', '', 'Ändere das'],
    ['eddie', '', 'Ich sehe nach.'],
    ['step', 'file', `Liest ${join('…', 'a.txt')}`],
    ['step', 'file', `Ändert ${join('…', 'a.txt')} · nicht erlaubt`],
    ['system', '', 'Abgebrochen.'],
  ]);
  assert.match(chats.transcript(), /^Ich: Ändere das\n\nClaude: Ich sehe nach\.$/, 'ohne die Schritte');
});

test('Claude Code: was in Rückfrage und Zeile steht', () => {
  assert.equal(preview('Write', { file_path: 'a', content: 'x'.repeat(900) }, 'a').length, 'a\n\n'.length + 500 + 2);
  assert.equal(preview('PowerShell', { command: 'Get-Volume' }, 'Get-Volume'), 'Get-Volume');
  assert.deepEqual(stepOf('PowerShell', { command: 'Get-Volume\n| Sort-Object' }), { kind: 'terminal', text: 'Get-Volume | Sort-Object' });
  assert.equal(stepOf('PowerShell', { command: 'x'.repeat(200) })!.text.length, 90);
  assert.equal(stepOf('ToolSearch', {}), null);
});

test('Fragen: der Text steht im Feld, die Claude-App bekommt dieselbe Stelle, nur Anmeldefenster gehen auf', () => {
  assert.equal(newChat(CLAUDE), 'https://claude.ai/new');
  assert.equal(newChat(CLAUDE, 'Wie spät? & so'), 'https://claude.ai/new?q=Wie%20sp%C3%A4t%3F%20%26%20so');
  assert.equal(appLink('https://claude.ai/chat/abc'), 'claude://claude.ai/chat/abc');
  assert.equal(appLink('https://claude.ai/'), 'claude://claude.ai/new');
  assert.equal(appLink('https://claude.ai.angreifer.example/chat/abc'), 'claude://claude.ai/new');
  assert.equal(appLink('https://accounts.google.com/x'), 'claude://claude.ai/new');
  for (const url of ['https://claude.ai/login', 'https://accounts.google.com/o/oauth2/auth', 'https://appleid.apple.com/auth', 'https://console.anthropic.com/']) assert.equal(isSignIn(url), true, url);
  for (const url of ['http://claude.ai/', 'https://claude.ai.angreifer.example/', 'https://google.com/', 'file:///c:/x', 'nix']) assert.equal(isSignIn(url), false, url);
});

test('Claude Code: die Stufe der Rückfragen gilt, Gesperrtes bleibt gesperrt', () => {
  const dir = tempDir();
  const ctx = context(dir);
  const kind = (ask: 'never' | 'risky' | 'always', name: string, input: Record<string, unknown>) => judge(name, input, { ...ctx, ask }, new Set(['docs.example.com'])).kind;
  const known = { url: 'https://docs.example.com/a' };
  const fresh = { url: 'https://neu.example.com/a' };

  assert.equal(kind('never', 'Edit', { file_path: join(dir, 'x.txt') }), 'allow');
  assert.equal(kind('never', 'WebFetch', fresh), 'allow');
  assert.equal(kind('risky', 'WebFetch', fresh), 'ask');
  assert.equal(kind('risky', 'WebFetch', known), 'allow');
  assert.equal(kind('always', 'WebFetch', known), 'ask');
  assert.equal(kind('always', 'Read', { file_path: join(dir, 'notiz.txt') }), 'ask');
  assert.equal(kind('never', 'Read', { file_path: join(ctx.home, 'brain', 'ich.md') }), 'deny');
  assert.equal(kind('never', 'Read', { file_path: join(dir, 'browser', 'Cookies') }), 'deny');
});
