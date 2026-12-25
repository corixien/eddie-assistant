/** Prüft, ob der Rechner bereit ist. Mit `--claude` wird auch ein echter Mini-Aufruf gemacht. */
import { spawnSync } from 'node:child_process';
import { ClaudeRunner } from './agent/runner.ts';
import { serverUrl } from './auth.ts';
import { Config } from './config.ts';
import { Db } from './db.ts';
import { KeeperClient } from './keeper/client.ts';

export async function doctor(testClaude = process.argv.includes('--claude')): Promise<boolean> {
  let good = true;
  const line = (ok: boolean | null, text: string) => {
    console.log(`${ok === null ? '–' : ok ? '✓' : '✗'} ${text}`);
    if (ok === false) good = false;
  };

  const major = Number(process.versions.node.split('.')[0]);
  line(major >= 24, `Node ${process.versions.node} (mindestens 24)`);
  const config = new Config();
  line(true, `Datenordner ${config.paths.home}`);
  try {
    const db = new Db(config.paths.db);
    db.sql.exec('SELECT 1 FROM messages_fts LIMIT 0');
    line(true, `Datenbank mit Volltextsuche, ${db.devices().length} Gerät(e)`);
    db.close();
  } catch (error) {
    line(false, `Datenbank: ${(error as Error).message}`);
  }
  line(true, `Erreichbar unter ${serverUrl(config)}${config.value.publicUrl ? '' : ' (nur im eigenen Netz; publicUrl setzen für unterwegs)'}`);

  const tailscale = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8', windowsHide: true });
  line(tailscale.status === 0 ? true : null, tailscale.status === 0 ? 'Tailscale läuft' : 'Tailscale nicht gefunden (nötig für den Zugriff von unterwegs)');

  if (config.value.keeper.socket) {
    const keeper = new KeeperClient(config.value.keeper.socket);
    try {
      const s = await keeper.call<{ locked: boolean; initialized: boolean; browser: boolean }>('vault.status', {}, 5000);
      line(true, `Keeper erreichbar, Tresor ${s.initialized ? (s.locked ? 'gesperrt (in der App entsperren)' : 'offen') : 'noch nicht angelegt'}`);
      line(s.browser ? true : null, s.browser ? 'Browser für Eddie gefunden' : 'Kein Chromium gefunden');
    } catch {
      line(null, 'Keeper nicht erreichbar (läuft der Server schon, hält er die Verbindung)');
    }
    keeper.close();
  } else line(null, 'Tresor und Browser nicht eingerichtet');

  if (testClaude) {
    const runner = new ClaudeRunner(() => config.value.claudePath);
    const result = await runner.run({
      prompt: 'Antworte nur mit dem Wort: bereit',
      system: 'Du antwortest mit genau einem Wort.',
      model: config.value.model.chat,
      builtin: [],
      mcpServers: {},
      cwd: config.paths.work,
      persist: false,
      maxTurns: 1,
      authorize: async () => ({ allow: false, reason: 'nein' }),
    });
    line(!result.error, result.error ? `Claude antwortet nicht (${result.error}): ${result.errorText.slice(0, 200)}` : `Claude antwortet (${config.value.model.chat}): ${result.text.slice(0, 40)}`);
  } else line(null, 'Claude nicht geprüft (eddie doctor --claude)');

  return good;
}
