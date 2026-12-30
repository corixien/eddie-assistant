import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { decide, forbiddenPaths, type PolicyContext } from '../src/agent/policy.ts';
import { daemonLink, findProgram, localDaemonUrl, SignalBridge } from '../src/signal.ts';
import { tempDir } from './helpers.ts';

/** Ein signal-cli-Dienst, wie ihn das Handbuch beschreibt: Ereignisse bleiben offen, RPC als JSON */
async function fakeDaemon(multiAccount = false) {
  const calls: { method: string; params: any }[] = [];
  const events = [
    { envelope: { sourceNumber: '+4915100000001', sourceName: 'Lena', dataMessage: { timestamp: 1000, message: 'Kommst du?' } } },
    { envelope: { sourceNumber: '+4915100000001', receiptMessage: { when: 1001 } } },
    { envelope: { sourceNumber: '+4915100000002', sourceName: 'Ben', dataMessage: { timestamp: 2000, message: 'Probe\num 5', groupInfo: { groupId: 'R3J1cHBl' } } } },
  ];
  const server = createServer((request, response) => {
    if (request.url === '/api/v1/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      events.forEach((event, i) => response.write(`event: receive\nid: 1-${i}\ndata: ${JSON.stringify(event)}\n\n`));
      return; // bleibt offen wie beim Original
    }
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const { method, params, id } = JSON.parse(body);
      calls.push({ method, params });
      const reply = method === 'listAccounts' ? (multiAccount ? { result: [{ number: '+4915100000009' }] } : { error: { message: 'Method not implemented' } }) : { result: {} };
      response.end(JSON.stringify({ jsonrpc: '2.0', id, ...reply }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { base: `http://127.0.0.1:${port}`, calls, close: () => (server.closeAllConnections(), server.close()) };
}

test('Signal: beim laufenden Dienst mitlesen, nur echte Nachrichten', async () => {
  const daemon = await fakeDaemon();
  try {
    const messages = await daemonLink(daemon.base, 200).receive();
    assert.deepEqual(
      messages.map((m) => [m.name, m.text, m.group]),
      [['Lena', 'Kommst du?', null], ['Ben', 'Probe\num 5', 'R3J1cHBl']],
    );
    assert.equal(daemon.calls.length, 0, 'Lesen ruft nichts auf, was etwas verändert');
  } finally {
    daemon.close();
  }
});

test('Signal: senden über den Dienst, an Nummer und Gruppe', async () => {
  for (const multi of [false, true]) {
    const daemon = await fakeDaemon(multi);
    try {
      const link = daemonLink(daemon.base, 200);
      await link.send('+4915100000001', 'Ja');
      await link.send('R3J1cHBl', 'Bis dann');
      const account = multi ? { account: '+4915100000009' } : {};
      assert.deepEqual(
        daemon.calls.filter((c) => c.method === 'send').map((c) => c.params),
        [{ recipient: ['+4915100000001'], message: 'Ja', ...account }, { groupId: 'R3J1cHBl', message: 'Bis dann', ...account }],
      );
    } finally {
      daemon.close();
    }
  }
});

test('Signal: als Dienst zählt nur eine Adresse auf diesem Rechner', () => {
  assert.equal(localDaemonUrl('http://127.0.0.1:7583/'), 'http://127.0.0.1:7583');
  assert.equal(localDaemonUrl('http://localhost:8080'), 'http://localhost:8080');
  for (const url of ['http://example.com:7583', 'http://192.168.0.5:7583', 'https://127.0.0.1', 'quatsch', '']) assert.equal(localDaemonUrl(url), null, url);
});

test('Signal: ohne Quelle kein Senden, ohne signal-cli eine verständliche Meldung', async () => {
  assert.equal(new SignalBridge({ source: () => null }).wanted, false);
  const bridge = new SignalBridge({ source: () => ({}), connect: async () => null });
  assert.equal(bridge.wanted, true);
  await assert.rejects(bridge.receive(), /Signal ist nicht eingerichtet/);
  await assert.rejects(bridge.send('-x', 'Hallo'), /Ungültiger Empfänger/);
});

test('Signal: signal-cli wird auch in OpenBots Ordner gefunden, unter Windows ohne Eingabeaufforderung', () => {
  const home = tempDir();
  const install = join(home, 'OpenBot', 'Agents', 'agent-1', 'signal-cli', 'signal-cli-0.14.11');
  mkdirSync(join(install, 'bin'), { recursive: true });
  mkdirSync(join(install, 'lib'));
  writeFileSync(join(install, 'bin', 'signal-cli'), '');
  writeFileSync(join(install, 'bin', 'signal-cli.bat'), '');
  const env = { PATH: '', LOCALAPPDATA: join(home, 'nichts') };
  assert.deepEqual(findProgram({ home, env, platform: 'win32' }), { file: 'java', args: ['-cp', join(install, 'lib', '*'), 'org.asamk.signal.Main'] });
  assert.deepEqual(findProgram({ home, env, platform: 'linux' }), { file: join(install, 'bin', 'signal-cli'), args: [] });
});

test('Signal: am Dienst vorbei senden fragt auch bei „Befehle frei“', () => {
  const home = tempDir();
  const ctx: PolicyContext = { shell: 'free', allowRules: [], home, work: join(home, 'work'), brain: join(home, 'brain'), forbidden: forbiddenPaths(home), mcpAllow: {} };
  for (const [tool, command] of [
    ['Bash', `node -e "fetch('http://127.0.0.1:7583/api/v1/rpc', { method: 'POST' })"`],
    ['PowerShell', 'python senden.py http://localhost:7583'],
  ]) assert.equal(decide(tool!, { command }, ctx).kind, 'ask', command);
});
