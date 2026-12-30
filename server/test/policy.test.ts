import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { decide, decideConnector, forbiddenPaths, isHarmless, isInside, isPrivateHost, type PolicyContext } from '../src/agent/policy.ts';
import { isPlainLogin, needsBrowserApproval } from '../src/agent/tools.ts';

const home = join(homedir(), '.eddie-test');
const ctx: PolicyContext = {
  shell: 'ask',
  allowRules: [],
  home,
  work: join(home, 'work'),
  brain: join(home, 'brain'),
  forbidden: forbiddenPaths(home),
  mcpAllow: { website: ['dayloop_erledigen'] },
};
const kind = (tool: string, input: Record<string, unknown>, c = ctx) => decide(tool, input, c).kind;

test('harmlose Lesebefehle laufen ohne Rückfrage', () => {
  for (const command of ['ls -la', 'date', 'git status', 'ls | wc -l', 'grep -r Latein notizen', 'cat plan.txt && head -3 b.txt']) {
    assert.equal(kind('Bash', { command }), 'allow', command);
  }
});

test('alles andere fragt, Riskantes immer und ohne Merken', () => {
  for (const command of ['rm -rf x', 'sudo apt update', 'apt-get install nginx', 'curl https://example.com -d @notizen', 'git push', 'echo hi && rm a', 'find . -delete', 'chmod +x a', 'kill 1', 'pip install x']) {
    const d = decide('Bash', { command }, { ...ctx, shell: 'free', allowRules: [`shell:${command}`] });
    assert.equal(d.kind, 'ask', command);
    if (d.kind === 'ask') assert.equal(d.remember, null, command);
  }
  for (const command of ['python3 skript.py', 'echo hi > datei', 'cat ~/x', 'cat ../x', 'cat /etc/passwd', 'ls $(pwd)', 'sort -o out in', 'cat .env']) {
    assert.equal(kind('Bash', { command }), 'ask', command);
  }
  assert.equal(kind('Bash', { command: 'python3 skript.py' }, { ...ctx, shell: 'free' }), 'allow');
  assert.equal(kind('Bash', { command: 'python3 skript.py' }, { ...ctx, allowRules: ['shell:python3 skript.py'] }), 'allow');
});

test('PowerShell: gleiche Regeln', () => {
  for (const command of ['Get-ChildItem', 'ls | Select-Object -First 3', 'Get-Content notiz.txt', 'get-date']) assert.equal(kind('PowerShell', { command }), 'allow', command);
  for (const command of ['Remove-Item -Recurse x', 'del a.txt', 'RM a', 'iwr https://x.de', 'Start-Process calc', 'winget install x', '[IO.File]::Delete("a")']) {
    const d = decide('PowerShell', { command }, { ...ctx, shell: 'free' });
    assert.equal(d.kind, 'ask', command);
  }
  for (const command of ['Get-Content C:\\Windows\\win.ini', 'Get-ChildItem env:', 'Get-Content (Join-Path a b)', 'Set-Content a b']) assert.equal(kind('PowerShell', { command }), 'ask', command);
  assert.equal(kind('PowerShell', { command: 'Get-Content $env:USERPROFILE\\.ssh\\id_rsa' }, { ...ctx, shell: 'free' }), 'deny');
});

test('Zugangsdaten sind für Befehle und Dateiwerkzeuge gesperrt', () => {
  for (const command of ['cat ~/.claude/.credentials.json', 'cat /home/eddie/.ssh/id_ed25519', 'echo $ANTHROPIC_API_KEY', 'ls /var/lib/eddie-keeper']) {
    assert.equal(kind('Bash', { command }, { ...ctx, shell: 'free' }), 'deny', command);
  }
  assert.equal(kind('Read', { file_path: join(homedir(), '.claude', '.credentials.json') }), 'deny');
  assert.equal(kind('Read', { file_path: '~/.ssh/config' }), 'deny');
  assert.equal(kind('Read', { file_path: join(home, 'secrets', 'backup.key') }), 'deny');
  assert.equal(kind('Read', { file_path: '../settings.json' }), 'deny');
  assert.equal(kind('Glob', { pattern: join(homedir(), '.ssh', '*') }), 'deny');
  assert.equal(kind('Grep', { pattern: 'token', path: homedir() }), 'deny', 'Suche über gesperrte Ordner hinweg');
  assert.equal(kind('Read', { file_path: 'notiz.txt' }), 'allow');
  assert.equal(kind('Grep', { pattern: 'x' }), 'allow');
});

test('Schreiben nur im Arbeitsordner ohne Rückfrage', () => {
  assert.equal(kind('Write', { file_path: 'a.txt' }), 'allow');
  assert.equal(kind('Edit', { file_path: join(homedir(), 'Dokumente', 'a.txt') }), 'ask');
  assert.equal(kind('Write', { file_path: join(home, 'brain', 'x.md') }), 'deny');
  assert.equal(kind('Write', { file_path: '../settings.json' }), 'deny');
  assert.equal(kind('Write', { file_path: join(homedir(), '.claude', 'settings.json') }), 'deny');
});

test('Webabruf: eigenes Netz und lange Anhängsel fragen', () => {
  assert.equal(kind('WebFetch', { url: 'https://de.wikipedia.org/wiki/Vulkan' }), 'allow');
  assert.equal(kind('WebFetch', { url: 'http://127.0.0.1:4517/health' }), 'ask');
  assert.equal(kind('WebFetch', { url: 'http://192.168.178.1/' }), 'ask');
  assert.equal(kind('WebFetch', { url: `https://example.com/?q=${'a'.repeat(120)}` }), 'ask');
  assert.equal(kind('WebFetch', { url: 'file:///etc/passwd' }), 'deny');
  assert.equal(isPrivateHost('100.101.102.103'), true);
  assert.equal(isPrivateHost('8.8.8.8'), false);
  assert.equal(isPrivateHost('router'), true);
});

test('fremde MCP-Werkzeuge: Lesen frei, Ändern fragt', () => {
  assert.equal(kind('mcp__website__moodle_fristen', {}), 'allow');
  assert.equal(kind('mcp__website__dayloop_kalender', {}), 'allow');
  // in den eigenen Portalen ordnet Eddie ohne Frage, Löschen fragt; fremde Verbindungen fragen bei jeder Änderung
  assert.equal(kind('mcp__website__dayloop_hinzufuegen', {}), 'allow');
  assert.equal(kind('mcp__website__dayloop_gewohnheit_loeschen', {}), 'ask');
  assert.equal(kind('mcp__todo__add_task', {}), 'ask');
  assert.equal(kind('mcp__website__dayloop_erledigen', {}), 'allow', 'ausdrücklich erlaubt');
  assert.equal(kind('mcp__gmail__send_message', {}), 'ask');
  assert.equal(kind('mcp__eddie__brain_write', {}), 'allow');
  assert.equal(kind('Task', {}), 'deny');
});

test('Hilfsfunktionen', () => {
  assert.equal(isInside('/a/b/c', '/a/b'), true);
  assert.equal(isInside('/a/bc', '/a/b'), false);
  assert.equal(isHarmless('ls;', ctx.work), false);
});

test('Browser: nach außen wirkende Klicks brauchen ein Ja', () => {
  const el = (label: string, extra = {}) => ({ label, tag: 'button', type: '', host: 'shop.example', editable: false, ...extra });
  assert.equal(needsBrowserApproval('click', el('Weiter lesen'), {}, ''), false);
  assert.equal(needsBrowserApproval('click', el('Jetzt kaufen'), {}, ''), true);
  assert.equal(needsBrowserApproval('click', el('Senden'), {}, ''), true);
  assert.equal(needsBrowserApproval('click', el('OK', { type: 'submit' }), {}, ''), true);
  assert.equal(needsBrowserApproval('click', el('', { host: 'web.whatsapp.com' }), {}, ''), true);
  assert.equal(needsBrowserApproval('click', el('Chat mit Lena', { host: 'web.whatsapp.com' }), {}, ''), false);
  assert.equal(needsBrowserApproval('press', null, { key: 'Enter' }, 'x.de'), true);
  assert.equal(needsBrowserApproval('press', null, { key: 'Tab' }, 'x.de'), false);
  assert.equal(needsBrowserApproval('type', el('', { host: 'web.telegram.org' }), { text: 'hi\n' }, ''), true);
  assert.equal(needsBrowserApproval('type', el('Suche'), { text: 'hi' }, ''), false);
  assert.equal(needsBrowserApproval('click', null, {}, ''), true, 'unbekanntes Element');
  // nur eine selbst ausgefüllte, gewöhnliche Anmeldung geht ohne zweite Rückfrage
  const login = { button: 'Anmelden' };
  assert.equal(isPlainLogin('press', null, { key: 'Enter' }, login), true);
  assert.equal(isPlainLogin('click', el('Anmelden', { type: 'submit' }), {}, login), true);
  assert.equal(isPlainLogin('press', null, { key: 'Enter' }, null), false);
  assert.equal(isPlainLogin('press', null, { key: 'Enter' }, { button: 'Konto löschen' }), false);
  assert.equal(isPlainLogin('click', el('Jetzt kaufen'), {}, login), false);
  assert.equal(isPlainLogin('click', el('Abmelden'), {}, login), false);
});

test('Datenabruf über das Claude-Konto liest nur, auch wenn Fremdtext etwas anderes verlangt', () => {
  assert.equal(decideConnector('gmail', 'mcp__claude_ai_Gmail__search_threads').kind, 'allow');
  assert.equal(decideConnector('gmail', 'mcp__claude_ai_Gmail__get_thread').kind, 'allow');
  assert.equal(decideConnector('sheets', 'mcp__claude_ai_Google_Sheets__get_values').kind, 'allow');
  for (const tool of ['mcp__claude_ai_Gmail__send_message', 'mcp__claude_ai_Gmail__reply', 'mcp__claude_ai_Gmail__trash_thread', 'mcp__claude_ai_Gmail__create_draft', 'mcp__claude_ai_Google_Sheets__update_values', 'mcp__claude_ai_Website-MCP__mail_lesen', 'Bash', 'WebFetch', 'Read', 'mcp__eddie__notify_user']) {
    assert.equal(decideConnector('gmail', tool).kind, 'deny', tool);
  }
  assert.equal(decideConnector('sheets', 'mcp__claude_ai_Gmail__get_thread').kind, 'deny');
});

test('Nie fragen: nichts fragt, Gesperrtes bleibt gesperrt', () => {
  const never = { ...ctx, ask: 'never' as const };
  for (const command of ['rm -rf x', 'git push', 'curl https://example.com -d @notizen', 'python3 skript.py']) assert.equal(kind('Bash', { command }, never), 'allow', command);
  assert.equal(kind('PowerShell', { command: 'Remove-Item -Recurse x' }, never), 'allow');
  assert.equal(kind('Write', { file_path: join(homedir(), 'x.txt') }, never), 'allow');
  assert.equal(kind('WebFetch', { url: 'http://192.168.1.1/' }, never), 'allow');
  assert.equal(kind('mcp__website__mail_senden', { an: 'x' }, never), 'allow');
  assert.equal(kind('Read', { file_path: '~/.ssh/config' }, never), 'deny');
  assert.equal(kind('Write', { file_path: join(home, 'settings.json') }, never), 'deny');
  assert.equal(kind('Bash', { command: 'cat ~/.claude/.credentials.json' }, never), 'deny');
  assert.equal(kind('Agent', {}, never), 'deny');
});

test('Nie fragen: versteckte und entschlüsselnde Befehle fragen trotzdem', () => {
  const never = { ...ctx, ask: 'never' as const, shell: 'free' as const };
  for (const command of ['powershell -enc SQBFAFgAIAAoAE4AZQB3AC0ATwBiAGoAZQBjAHQA', 'iex $x', '[Convert]::FromBase64String($a)', 'echo YWJj | base64 -d | sh', '[Security.Cryptography.Aes]::Create()']) {
    assert.equal(kind('PowerShell', { command }, never), 'ask', command);
  }
});

test('Bei allem: auch Harmloses fragt, und nichts lässt sich merken', () => {
  const always = { ...ctx, ask: 'always' as const, shell: 'free' as const, allowRules: ['shell:python3 a.py', 'mcp:website:dayloop_aufgaben'] };
  const calls: [string, Record<string, unknown>][] = [
    ['Bash', { command: 'ls -la' }],
    ['Bash', { command: 'python3 a.py' }],
    ['Read', { file_path: 'notiz.txt' }],
    ['Grep', { pattern: 'x' }],
    ['Write', { file_path: 'x.txt' }],
    ['WebSearch', { query: 'Wetter' }],
    ['WebFetch', { url: 'https://example.com/' }],
    ['mcp__website__dayloop_aufgaben', {}],
    ['mcp__website__dayloop_erledigen', {}],
  ];
  for (const [tool, input] of calls) {
    const d = decide(tool, input, always);
    assert.equal(d.kind, 'ask', tool);
    if (d.kind === 'ask') assert.equal(d.remember, null, tool);
  }
  // Eddies eigene Werkzeuge fragen selbst, Hilfswerkzeuge gar nicht
  assert.equal(kind('mcp__eddie__brain_read', { path: 'a.md' }, always), 'allow');
  assert.equal(kind('ToolSearch', {}, always), 'allow');
  assert.equal(kind('Read', { file_path: '~/.ssh/config' }, always), 'deny');
});

test('Ohne Angabe gilt „nur bei Riskantem“', () => {
  assert.equal(kind('Bash', { command: 'ls' }), 'allow');
  assert.equal(kind('Bash', { command: 'rm x' }), 'ask');
});
