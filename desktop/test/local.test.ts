/** „Lokal Claude“ ohne Netz: Folgefragen, neue Frage nach der Pause, Verlauf und was er darf. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../server/test/helpers.ts';
import { LocalClaude, NEW_AFTER } from '../src/main/local-claude.ts';

const SESSION = '11111111-2222-3333-4444-555555555555';
const deps = { pc: async () => ({ text: 'ok' }), approve: async () => false, model: 'test', executable: null };

test('Lokal Claude: Folgefrage im selben Gespräch, nach der Pause ein neues, der Verlauf bleibt', async () => {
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
  assert.deepEqual(seen[2].options.tools, ['WebSearch', 'WebFetch']);
  assert.deepEqual(Object.keys(seen[2].options.mcpServers), []);
  chats.setPc(true);
  await chats.send('Vierte', deps);
  assert.deepEqual(seen[3].options.tools, ['WebSearch']);
  assert.deepEqual(Object.keys(seen[3].options.mcpServers), ['pc']);
  chats.fresh();
  assert.equal(chats.view().pc, false);

  assert.equal(open().view().history.length, 2, 'über einen Neustart');
  chats.remove(chats.view().history[0]!.id);
  assert.equal(chats.view().history.length, 1);
});

test('Lokal Claude: ein Fehler steht im Gespräch und die nächste Frage geht wieder', async () => {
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
