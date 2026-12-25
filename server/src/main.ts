#!/usr/bin/env node
/** Befehle für den Server: eddie start | pair | devices | unpair | doctor | backup | restore | watch */
import QRCode from 'qrcode';
import { createApp, VERSION } from './app.ts';
import { addDevice, createPairCode, PAIR_MINUTES, pairLink, serverUrl } from './auth.ts';
import { passphrase, restore, writeBackup } from './backup.ts';
import { Config, paths } from './config.ts';
import { Db } from './db.ts';

const HELP = `Eddie ${VERSION}

  eddie start                     Server starten
  eddie pair                      Code und QR zum Koppeln eines Geräts
  eddie devices                   gekoppelte Geräte
  eddie unpair <id>               Gerät entfernen
  eddie watch <id>                einen Wächter einmal ausführen
  eddie backup [ordner]           verschlüsselt sichern
  eddie backup-key                Schlüssel der Sicherung anzeigen (sicher aufbewahren!)
  eddie restore <datei> <ordner>  Sicherung in leeren Ordner zurückholen (EDDIE_BACKUP_KEY setzen)
  eddie doctor                    prüfen, ob alles bereit ist

Datenordner: EDDIE_HOME oder ~/.eddie`;

async function main(): Promise<void> {
  const [command = 'help', ...args] = process.argv.slice(2);
  switch (command) {
    case 'start': {
      const app = createApp();
      const port = await app.start();
      console.log(`Eddie läuft auf ${app.config.value.host}:${port} (Daten: ${app.config.paths.home})`);
      if (app.db.devices().length === 0) console.log('Noch kein Gerät gekoppelt: eddie pair');
      let stopping = false;
      const stop = async () => {
        if (stopping) return;
        stopping = true;
        setTimeout(() => process.exit(0), 8000).unref();
        await app.stop();
        process.exit(0);
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      // von der PC-App gestartet: endet mit ihr
      if (process.env.EDDIE_PARENT_PIPE) {
        process.stdin.on('end', stop);
        process.stdin.resume();
      }
      return;
    }
    case 'pair': {
      const config = new Config();
      const db = new Db(config.paths.db);
      const code = createPairCode(db);
      db.close();
      const url = serverUrl(config);
      console.log(await QRCode.toString(pairLink(url, code), { type: 'terminal', small: true }));
      console.log(`Adresse: ${url}\nCode:    ${code}\nGültig:  ${PAIR_MINUTES} Minuten, einmal`);
      return;
    }
    case 'local-token': {
      // für die PC-App, die den Server selbst gestartet hat
      const db = new Db(new Config().paths.db);
      const { token, deviceId } = addDevice(db, args[0] ?? 'PC', 'pc');
      console.log(JSON.stringify({ token, deviceId }));
      db.close();
      return;
    }
    case 'devices': {
      const db = new Db(paths().db);
      const list = db.devices();
      for (const d of list) console.log(`${d.id}  ${d.kind.padEnd(5)}  ${d.name}  zuletzt ${new Date(d.lastSeen).toLocaleString('de-DE')}`);
      if (!list.length) console.log('Keine Geräte.');
      db.close();
      return;
    }
    case 'unpair': {
      const db = new Db(paths().db);
      console.log(db.removeDevice(args[0] ?? '') ? 'Entfernt.' : 'Dieses Gerät gibt es nicht.');
      db.close();
      return;
    }
    case 'watch': {
      const app = createApp();
      await app.jobs.watch(args[0] ?? '');
      for (const item of app.db.untriaged(20)) console.log(`- ${item.title}`);
      console.log(app.jobs.watcherStatus().find((w) => w.id === args[0])?.error ?? 'ok');
      app.db.close();
      return;
    }
    case 'backup': {
      const config = new Config();
      const db = new Db(config.paths.db);
      const dir = args[0] ?? config.value.backup.dir;
      if (!dir) throw new Error('Kein Ordner: eddie backup <ordner> oder backup.dir in settings.json');
      const files = await writeBackup(config.paths, db, { dir, keep: config.value.backup.keep, push: config.value.backup.push });
      console.log(`Gesichert: ${files.join(', ')}`);
      db.close();
      return;
    }
    case 'backup-key': {
      console.log(passphrase(new Config().paths));
      return;
    }
    case 'restore': {
      const [file, target] = args;
      const key = process.env.EDDIE_BACKUP_KEY;
      if (!file || !target || !key) throw new Error('So: EDDIE_BACKUP_KEY=… eddie restore <datei> <leerer ordner>');
      console.log(`${restore(file, key, target)} Dateien wiederhergestellt nach ${target}`);
      return;
    }
    case 'doctor': {
      const { doctor } = await import('./doctor.ts');
      process.exitCode = (await doctor()) ? 0 : 1;
      return;
    }
    default:
      console.log(HELP);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
