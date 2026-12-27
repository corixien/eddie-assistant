/** Setzt alle Teile zusammen. */
import type { Status } from '../../shared/protocol.ts';
import { ClaudeRunner, type Runner } from './agent/runner.ts';
import { Api } from './api.ts';
import { Approvals } from './approvals.ts';
import { Brain } from './brain.ts';
import { Calls } from './calls.ts';
import { Chat } from './chat.ts';
import { Config, paths } from './config.ts';
import { Db } from './db.ts';
import { Extensions } from './extensions/index.ts';
import { Connector } from './services/connector.ts';
import { Services } from './services/index.ts';
import { Hub } from './hub.ts';
import { Jobs } from './jobs.ts';
import { KeeperClient } from './keeper/client.ts';
import { quietReason } from './quiet.ts';
import { Terminals } from './remote.ts';
import { RemoteScreen } from './screen.ts';
import { SignalBridge } from './signal.ts';
import { SourceBook } from './sources.ts';
import { Uploads } from './uploads.ts';
import type { Found } from './watchers.ts';

export const VERSION = '0.1.0';

export interface AppOptions {
  home?: string;
  runner?: Runner;
  /** Für Tests: Wächter ersetzen */
  watch?: (id: string) => Promise<Found[]>;
}

export function createApp(options: AppOptions = {}) {
  const config = new Config(paths(options.home));
  const db = new Db(config.paths.db);
  const brain = new Brain(config.paths.brain, config.paths.trash);
  const hub = new Hub();
  const approvals = new Approvals((rule) => config.update({ allowRules: [...new Set([...config.value.allowRules, rule])] }));
  const calls = new Calls(db, {
    quiet: (now) => quietReason(config.value.quiet, hub.phoneState, now),
    phoneOnline: () => hub.online('phone'),
  });
  const socket = config.value.keeper.socket ?? process.env.EDDIE_KEEPER_SOCKET ?? null;
  const keeper = socket ? new KeeperClient(socket) : null;
  const signal = config.value.watchers.some((w) => w.type === 'signal' && w.enabled) ? SignalBridge.detect() : null;
  const claudePath = () => config.value.claudePath ?? process.env.EDDIE_CLAUDE_PATH ?? null;
  const runner = options.runner ?? new ClaudeRunner(claudePath);
  const notify = (title: string, text: string) => {
    hub.broadcast('notify', { title, text });
    db.addLog('meldung', text);
  };
  const changed = (what: 'today' | 'brain') => hub.broadcast('changed', { what });

  let listening = config.value.port;
  const extensions = new Extensions({
    config,
    port: () => listening,
    openInBrowser: keeper
      ? async (url) => {
          await keeper.call('browser.newTab', {});
          await keeper.call('browser.go', { url }, 60_000);
        }
      : null,
  });
  // die Quellen laufen über die Aufgabenplanung, die erst nach dem Chat entsteht
  const sources = new SourceBook({
    config,
    watch: (id) => jobs.watch(id),
    status: () => jobs.watcherStatus(),
    changed: () => (hub.broadcast('changed', { what: 'settings' }), changed('today')),
  });
  const services = new Services({ db, config, hub, extensions, connector: new Connector(runner, config), changed: (what) => hub.broadcast('changed', { what }) });
  const deps = { config, db, brain, calls, hub, approvals, keeper, signal, notify, changed, runner, extensions, services };
  const chat = new Chat({ ...deps, sources });
  const uploads = new Uploads(config.paths.work);
  const jobs = new Jobs({ ...deps, chat, watch: options.watch, uploads });
  const terminals = new Terminals();
  const screen = new RemoteScreen(() => config.value.screen.display);
  const started = Date.now();
  let timer: ReturnType<typeof setInterval> | null = null;
  let keeperState: Status['keeper'] = keeper ? 'unreachable' : 'off';

  chat.on('message', (m) => hub.broadcast('chat.message', m));
  chat.on('delta', (d) => hub.broadcast('chat.delta', d));
  chat.on('activity', (a) => hub.broadcast('chat.activity', a));
  chat.on('busy', (busy) => hub.broadcast('chat.busy', { busy }));
  chat.on('limit', (limit) => hub.broadcast('limit', limit));
  approvals.on('new', (a) => hub.broadcast('approval.new', a));
  approvals.on('resolved', (r) => hub.broadcast('approval.resolved', r));
  calls.on('ring', (call) => hub.broadcast('call.ring', call, 'phone'));
  calls.on('stop', (id) => hub.broadcast('call.stop', { id }, 'phone'));
  calls.on('changed', () => changed('today'));
  calls.on('gaveUp', (call) => {
    chat.post(`Verpasster Anruf: ${call.text}`, 'call');
    notify('Verpasster Anruf', call.text);
  });
  let closed = false;
  hub.on('connected', (c) => {
    if (c.kind === 'phone') setTimeout(() => closed || calls.tick(), 200).unref();
  });

  async function checkKeeper(): Promise<void> {
    if (!keeper) return;
    try {
      const s = await keeper.call<{ locked: boolean }>('vault.status', {}, 5000);
      keeperState = s.locked ? 'locked' : 'ready';
    } catch {
      keeperState = 'unreachable';
    }
  }

  const app = {
    config,
    db,
    brain,
    hub,
    approvals,
    calls,
    chat,
    jobs,
    keeper,
    signal,
    extensions,
    services,
    terminals,
    screen,
    uploads,
    port: config.value.port,

    status(): Status {
      const online = new Set(hub.all().map((c) => c.deviceId));
      return {
        version: VERSION,
        uptime: Math.round((Date.now() - started) / 1000),
        model: config.value.model.chat,
        backgroundModel: config.value.model.background,
        busy: chat.busy,
        limit: chat.limit,
        devices: db.devices().map((d) => ({ ...d, online: online.has(d.id) })),
        watchers: jobs.watcherStatus(),
        keeper: keeperState,
        quiet: quietReason(config.value.quiet, hub.phoneState),
      };
    },

    dropDevice(_id: string): void {},

    async start(overrides: { port?: number; host?: string } = {}): Promise<number> {
      const port = await app.api.listen(overrides.port ?? config.value.port, overrides.host ?? config.value.host);
      app.port = listening = port;
      await checkKeeper();
      jobs.tick();
      let beat = 0;
      timer = setInterval(() => {
        jobs.tick();
        if (++beat % 12 === 0) void checkKeeper();
      }, 5000);
      return port;
    },

    async stop(): Promise<void> {
      if (timer) clearInterval(timer);
      chat.stop();
      approvals.cancelAll();
      terminals.killAll();
      extensions.close();
      await chat.idle();
      await jobs.settled();
      await app.api.close();
      closed = true;
      keeper?.close();
      db.close();
    },

    api: null as unknown as Api,
  };
  app.api = new Api(app);
  return app;
}

export type App = ReturnType<typeof createApp>;
