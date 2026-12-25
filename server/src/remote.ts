/** Fernsteuerung des Servers: Terminal und Claude-Code-Sitzungen. */
import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { listSessions, query } from '@anthropic-ai/claude-agent-sdk';
import { cleanEnv } from './agent/runner.ts';
import type { Approvals } from './approvals.ts';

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

export interface CodeSession {
  id: string;
  title: string;
  cwd: string;
  modified: number;
}

export class CodeSessions {
  #approvals: Approvals;
  #running = new Map<string, AbortController>();
  #executable: () => string | null;

  constructor(approvals: Approvals, executable: () => string | null = () => null) {
    this.#approvals = approvals;
    this.#executable = executable;
  }

  async list(limit = 40): Promise<CodeSession[]> {
    const sessions = await listSessions({ limit });
    return sessions.map((s) => ({ id: s.sessionId, title: (s.customTitle ?? s.summary ?? s.firstPrompt ?? s.sessionId).slice(0, 120), cwd: s.cwd ?? '', modified: s.lastModified }));
  }

  get running(): string[] {
    return [...this.#running.keys()];
  }

  /**
   * Führt einen Auftrag als Claude-Code-Sitzung aus. Jeder Schritt, der fragen würde,
   * wird an den Menschen weitergereicht.
   */
  start(run: string, options: { prompt: string; cwd: string; resume?: string; model?: string }, send: Send): void {
    if (!statSync(options.cwd).isDirectory()) throw new Error('Diesen Ordner gibt es nicht');
    const controller = new AbortController();
    this.#running.set(run, controller);
    void (async () => {
      try {
        const executable = this.#executable();
        for await (const message of query({
          prompt: options.prompt,
          options: {
            cwd: options.cwd,
            resume: options.resume,
            model: options.model,
            systemPrompt: { type: 'preset', preset: 'claude_code' },
            settingSources: ['user', 'project'],
            permissionMode: 'default',
            abortController: controller,
            env: cleanEnv(),
            ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
            canUseTool: async (tool, input, { signal }) => {
              const ok = await this.#approvals.ask({ tool, title: `Claude-Code-Sitzung: ${tool} erlauben?`, detail: JSON.stringify(input, null, 2).slice(0, 1500) }, signal);
              return ok ? { behavior: 'allow' } : { behavior: 'deny', message: 'Vom Menschen nicht erlaubt.' };
            },
          },
        })) {
          if (message.type === 'system' && message.subtype === 'init') send({ run, session: message.session_id });
          else if (message.type === 'assistant') {
            for (const block of message.message.content) {
              if (block.type === 'text' && block.text.trim()) send({ run, text: block.text.trim() });
              if (block.type === 'tool_use') send({ run, tool: `${block.name} ${JSON.stringify(block.input).slice(0, 200)}` });
            }
          } else if (message.type === 'result') send({ run, done: true, error: message.subtype === 'success' ? (message.is_error ? message.result : null) : message.subtype });
        }
      } catch (error) {
        send({ run, done: true, error: error instanceof Error ? error.message : String(error) });
      } finally {
        this.#running.delete(run);
      }
    })();
  }

  stop(run: string): boolean {
    const controller = this.#running.get(run);
    controller?.abort();
    return !!controller;
  }
}
