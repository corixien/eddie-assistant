/**
 * Eddie bei Windows als Browser anmelden. Welchen Browser Windows nimmt, entscheidet der Mensch selbst in den
 * Einstellungen; hier entstehen nur die Einträge, damit Eddie dort zur Wahl steht.
 */
import { execFile } from 'node:child_process';

const PROG = 'EddieHTML';
const CLIENT = 'HKCU\\Software\\Clients\\StartMenuInternet\\Eddie';

/** Die Einträge als Paare aus Schlüssel, Name (leer = Standardwert) und Wert. */
export function registryEntries(exe: string): [string, string, string][] {
  // „--“ davor: was danach kommt, ist nie ein Schalter, auch wenn eine Adresse so aussieht
  const command = `"${exe}" -- "%1"`;
  const icon = `${exe},0`;
  const prog = `HKCU\\Software\\Classes\\${PROG}`;
  const capabilities = `${CLIENT}\\Capabilities`;
  return [
    [prog, '', 'Eddie HTML-Dokument'],
    [prog, 'URL Protocol', ''],
    [`${prog}\\DefaultIcon`, '', icon],
    [`${prog}\\shell\\open\\command`, '', command],
    [CLIENT, '', 'Eddie'],
    [`${CLIENT}\\DefaultIcon`, '', icon],
    [`${CLIENT}\\shell\\open\\command`, '', `"${exe}" --browser`],
    [capabilities, 'ApplicationName', 'Eddie'],
    [capabilities, 'ApplicationDescription', 'Der Browser von Eddie'],
    [capabilities, 'ApplicationIcon', icon],
    [`${capabilities}\\StartMenu`, 'StartMenuInternet', 'Eddie'],
    [`${capabilities}\\URLAssociations`, 'http', PROG],
    [`${capabilities}\\URLAssociations`, 'https', PROG],
    [`${capabilities}\\FileAssociations`, '.htm', PROG],
    [`${capabilities}\\FileAssociations`, '.html', PROG],
    ['HKCU\\Software\\RegisteredApplications', 'Eddie', 'Software\\Clients\\StartMenuInternet\\Eddie\\Capabilities'],
  ];
}

const reg = (args: string[]) =>
  new Promise<void>((done, fail) => execFile('reg.exe', args, { windowsHide: true }, (error) => (error ? fail(error) : done())));

export async function registerBrowser(exe: string): Promise<void> {
  if (process.platform !== 'win32') return;
  for (const [key, name, value] of registryEntries(exe)) await reg(['add', key, ...(name ? ['/v', name] : ['/ve']), '/t', 'REG_SZ', '/d', value, '/f']);
}

/** Die Seite in den Windows-Einstellungen, auf der man Eddie als Standard festlegt. */
export const DEFAULT_APPS = 'ms-settings:defaultapps?registeredAppUser=Eddie';
