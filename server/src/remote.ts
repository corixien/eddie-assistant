/** Fernsteuerung des Servers: die Befehlszeile. */
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { cleanEnv } from './agent/runner.ts';

export type Send = (data: unknown) => void;

export class Terminals {
  #running = new Map<number, ChildProcess>();
  #next = 1;

  /** Ein Befehl je Aufruf; die Ausgabe kommt stückweise. Das Arbeitsverzeichnis bleibt über cd erhalten. */
  run(command: string, cwd: string, send: Send): { id: number; cwd: string } {
    let dir = cwd || homedir();
    try {
      if (!statSync(dir).isDirectory()) dir = homedir();
    } catch {
      dir = homedir();
    }
    const id = this.#next++;
    const win = process.platform === 'win32';
    const marker = '__eddie_cwd__';
    const script = win
      ? `${command}; Write-Output "${marker}$((Get-Location).Path)"`
      : `${command}\nstatus=$?\necho "${marker}$PWD"\nexit $status`;
    const child = spawn(win ? 'powershell.exe' : 'bash', win ? ['-NoProfile', '-NonInteractive', '-Command', script] : ['-c', script], {
      cwd: dir,
      env: cleanEnv(),
      windowsHide: true,
      detached: !win,
    });
    this.#running.set(id, child);
    let total = 0;
    let rest = '';
    let newCwd = dir;
    const forward = (chunk: Buffer) => {
      if (total > 512 * 1024) return;
      total += chunk.length;
      const text = rest + chunk.toString('utf8');
      const lines = text.split('\n');
      rest = lines.pop() ?? '';
      const out: string[] = [];
      for (const line of lines) {
        const at = line.indexOf(marker);
        if (at >= 0) {
          newCwd = line.slice(at + marker.length).trim() || newCwd;
          if (at > 0) out.push(line.slice(0, at));
        } else out.push(line);
      }
      if (out.length) send({ id, data: `${out.join('\n')}\n` });
      if (total > 512 * 1024) send({ id, data: '\n… Ausgabe gekürzt\n' });
    };
    child.stdout.on('data', forward);
    child.stderr.on('data', forward);
    const timer = setTimeout(() => this.kill(id), 15 * 60_000);
    timer.unref();
    child.on('error', (error) => send({ id, data: `${error.message}\n`, exit: -1, cwd: dir }));
    child.on('close', (code) => {
      clearTimeout(timer);
      this.#running.delete(id);
      const at = rest.indexOf(marker);
      if (at >= 0) newCwd = rest.slice(at + marker.length).trim() || newCwd;
      send({ id, data: at >= 0 ? rest.slice(0, at) : rest, exit: code ?? -1, cwd: newCwd });
    });
    return { id, cwd: dir };
  }

  kill(id: number): boolean {
    const child = this.#running.get(id);
    if (!child?.pid) return false;
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }
    return true;
  }

  killAll(): void {
    for (const id of [...this.#running.keys()]) this.kill(id);
  }
}
