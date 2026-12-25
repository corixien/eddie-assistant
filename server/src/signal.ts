/** Signal über signal-cli (nicht offiziell unterstützt; der Mensch kennt das Sperr-Risiko). */
import { execFile, spawnSync } from 'node:child_process';

export interface SignalMessage {
  from: string;
  name: string;
  ts: number;
  text: string;
  group: string | null;
}

export type Exec = (args: string[], timeoutMs: number) => Promise<string>;

export function parseReceive(output: string): SignalMessage[] {
  const out: SignalMessage[] = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    let envelope: any;
    try {
      envelope = JSON.parse(line).envelope;
    } catch {
      continue;
    }
    const data = envelope?.dataMessage;
    if (!data?.message) continue;
    out.push({
      from: envelope.sourceNumber ?? envelope.source ?? '',
      name: envelope.sourceName ?? '',
      ts: data.timestamp ?? envelope.timestamp ?? Date.now(),
      text: String(data.message).slice(0, 4000),
      group: data.groupInfo?.groupId ?? null,
    });
  }
  return out;
}

export class SignalBridge {
  #exec: Exec;

  constructor(exec: Exec) {
    this.#exec = exec;
  }

  /** null, wenn signal-cli nicht da ist oder kein Konto verknüpft wurde */
  static detect(binary = 'signal-cli'): SignalBridge | null {
    const probe = spawnSync(binary, ['listAccounts'], { encoding: 'utf8', timeout: 30_000, windowsHide: true, shell: process.platform === 'win32' });
    if (probe.status !== 0 || !/\+\d{5,}/.test(probe.stdout ?? '')) return null;
    const account = probe.stdout.match(/\+\d{5,}/)![0];
    return new SignalBridge(
      (args, timeout) =>
        new Promise((resolve, reject) => {
          execFile(binary, ['-a', account, '--output=json', ...args], { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
            if (error) reject(new Error(`signal-cli: ${stderr.slice(0, 300) || error.message}`));
            else resolve(stdout);
          });
        }),
    );
  }

  async receive(): Promise<SignalMessage[]> {
    return parseReceive(await this.#exec(['receive', '--timeout', '5'], 90_000));
  }

  async send(to: string, text: string): Promise<void> {
    const target = to.startsWith('+') ? [to] : ['-g', to];
    if (to.startsWith('-')) throw new Error('Ungültiger Empfänger');
    await this.#exec(['send', '-m', text, ...target], 60_000);
  }
}
