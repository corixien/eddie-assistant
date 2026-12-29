/**
 * Die Tabs der PC-App sehen für den Wächter wie ein Browser aus: Playwright hängt sich über die private Leitung
 * zwischen App und Wächter daran (kein Netzwerk, kein offener Port). Er sieht nur freigegebene Tabs, alle anderen
 * gibt es für ihn nicht. Erlaubt ist nur, was das Bedienen einer Seite braucht.
 */

/** Der Teil von Electrons `webContents.debugger`, den die Brücke braucht. */
export interface Debugger {
  isAttached(): boolean;
  attach(version?: string): void;
  detach(): void;
  sendCommand(method: string, params?: object, sessionId?: string): Promise<any>;
  on(event: string, listener: (...args: any[]) => void): unknown;
  off(event: string, listener: (...args: any[]) => void): unknown;
}

export interface BridgeTab {
  id: number;
  debugger: Debugger;
}

export interface BridgeHost<T extends BridgeTab> {
  /** Eddie will einen neuen Tab */
  create(): Promise<T>;
  close(tab: T): void;
  /** Benutzt der Mensch diesen Tab gerade selbst? Dann wird an Größe, Dialogen und Dateiwahl nichts verstellt. */
  inUse(tab: T): boolean;
  /** Eddie klickt oder tippt in diesem Tab */
  acting(tab: T): void;
  /** Kennung des Browsers für den Wächter */
  version(): { product: string; userAgent: string };
}

interface Entry<T> {
  tab: T;
  targetId: string;
  sessionId: string;
  announced: boolean;
  /** Sitzungen für eingebettete Rahmen anderer Herkunft */
  children: Set<string>;
  /** zusätzliche Sitzungen auf den Tab selbst, die der Wächter sich geholt hat */
  extra: Set<string>;
  emulated: boolean;
  stop(): void;
}

const CONTEXT = 'eddie-default';
/** die Sitzung auf „den Browser“, über die Playwright weitere Sitzungen holt */
const BROWSER = 'eddie-root';
/** Cookies und Speicher des ganzen Profils gehen den Wächter nichts an: dort liegen auch die privaten Anmeldungen. */
const FORBIDDEN = /^(Network\.(getAllCookies|clearBrowserCookies|clearBrowserCache|setCookie|setCookies|deleteCookies)|Storage\.|SystemInfo\.|DeviceAccess\.|Extensions\.|Autofill\.)/;
const TARGET_OK = new Set(['Target.setAutoAttach', 'Target.detachFromTarget', 'Target.getTargetInfo']);

export class CdpBridge<T extends BridgeTab> {
  #host: BridgeHost<T>;
  #send: (message: object) => void;
  #entries = new Map<number, Entry<T>>();
  #pending = new Map<number, Promise<string>>();
  /** Playwright hat sich angemeldet und will von Tabs hören */
  #listening = false;

  constructor(host: BridgeHost<T>, send: (message: object) => void) {
    this.#host = host;
    this.#send = send;
  }

  isShared(tab: T): boolean {
    return this.#entries.has(tab.id);
  }

  targetId(tab: T): string | undefined {
    return this.#entries.get(tab.id)?.targetId;
  }

  /** Gibt einen Tab frei; mehrfaches Freigeben ändert nichts. */
  share(tab: T): Promise<string> {
    const old = this.#entries.get(tab.id);
    if (old) return Promise.resolve(old.targetId);
    let pending = this.#pending.get(tab.id);
    if (!pending) {
      pending = this.#attach(tab).finally(() => this.#pending.delete(tab.id));
      this.#pending.set(tab.id, pending);
    }
    return pending;
  }

  async #attach(tab: T): Promise<string> {
    if (!tab.debugger.isAttached()) tab.debugger.attach('1.3');
    const { targetInfo } = await tab.debugger.sendCommand('Target.getTargetInfo');
    const entry: Entry<T> = { tab, targetId: targetInfo.targetId, sessionId: `eddie-tab-${tab.id}`, announced: false, children: new Set(), extra: new Set(), emulated: false, stop: () => {} };
    const message = (_event: unknown, method: string, params: any, session?: string) => {
      if (method === 'Target.attachedToTarget' && params?.sessionId) {
        // die Meldung zur eigenen Zusatzsitzung: Playwright hielte sie für einen fremden Rahmen und trennte sie
        if (params.targetInfo?.targetId === entry.targetId) return void entry.extra.add(params.sessionId);
        entry.children.add(params.sessionId);
      }
      if (!entry.announced) return;
      // Dialoge des Menschen beantwortet der Mensch, nicht der Wächter
      if (method.startsWith('Page.javascriptDialog') && this.#host.inUse(tab)) return;
      this.#send({ method, params, sessionId: session || entry.sessionId });
    };
    const detached = () => this.unshare(tab);
    tab.debugger.on('message', message);
    tab.debugger.on('detach', detached);
    entry.stop = () => {
      tab.debugger.off('message', message);
      tab.debugger.off('detach', detached);
    };
    this.#entries.set(tab.id, entry);
    if (this.#listening) this.#announce(entry, targetInfo);
    return entry.targetId;
  }

  #announce(entry: Entry<T>, info: { url?: string; title?: string; openerId?: string }): void {
    entry.announced = true;
    const targetInfo = { targetId: entry.targetId, type: 'page', title: info.title ?? '', url: info.url ?? '', attached: true, canAccessOpener: false, browserContextId: CONTEXT, ...(info.openerId ? { openerId: info.openerId } : {}) };
    this.#send({ method: 'Target.attachedToTarget', params: { sessionId: entry.sessionId, targetInfo, waitingForDebugger: false } });
  }

  /** Nimmt die Freigabe zurück; die Sitzung wird getrennt, damit auch nichts Eingerichtetes zurückbleibt. */
  unshare(tab: T): void {
    const entry = this.#entries.get(tab.id);
    if (!entry) return;
    this.#entries.delete(tab.id);
    entry.stop();
    for (const sessionId of entry.extra) this.#send({ method: 'Target.detachedFromTarget', sessionId: BROWSER, params: { sessionId, targetId: entry.targetId } });
    if (entry.announced) this.#send({ method: 'Target.detachedFromTarget', params: { sessionId: entry.sessionId, targetId: entry.targetId } });
    try {
      if (tab.debugger.isAttached()) tab.debugger.detach();
    } catch {
      /* der Tab ist schon weg */
    }
  }

  /** Der Mensch macht in diesem Tab weiter: vom Handy eingestellte Größe und Kennung zurücknehmen. */
  async restore(tab: T): Promise<boolean> {
    const entry = this.#entries.get(tab.id);
    if (!entry?.emulated) return false;
    entry.emulated = false;
    await tab.debugger.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await tab.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
    await tab.debugger.sendCommand('Emulation.setUserAgentOverride', { userAgent: this.#host.version().userAgent }).catch(() => {});
    return true;
  }

  /** Der Wächter ist neu gestartet oder weg: er muss sich neu anmelden. */
  reset(): void {
    this.#listening = false;
    for (const entry of this.#entries.values()) {
      entry.announced = false;
      entry.children.clear();
      for (const sessionId of entry.extra) void entry.tab.debugger.sendCommand('Target.detachFromTarget', { sessionId }).catch(() => {});
      entry.extra.clear();
    }
  }

  async receive(message: unknown): Promise<void> {
    const { id, method, params, sessionId } = (message ?? {}) as { id?: number; method?: string; params?: any; sessionId?: string };
    if (typeof id !== 'number' || typeof method !== 'string') return;
    try {
      const result = sessionId && sessionId !== BROWSER ? await this.#page(sessionId, method, params ?? {}) : await this.#root(method, params ?? {});
      this.#send({ id, sessionId, result: result ?? {} });
    } catch (error) {
      this.#send({ id, sessionId, error: { code: -32000, message: (error as Error).message } });
    }
  }

  #browser(method: string): object {
    if (method === 'Browser.getVersion') {
      const v = this.#host.version();
      return { protocolVersion: '1.3', product: v.product, revision: '', userAgent: v.userAgent, jsVersion: '' };
    }
    if (method === 'Browser.getWindowForTarget') return { windowId: 1, bounds: { left: 0, top: 0, width: 1280, height: 800, windowState: 'normal' } };
    return {};
  }

  async #root(method: string, params: any): Promise<object> {
    if (method.startsWith('Browser.')) return this.#browser(method);
    switch (method) {
      case 'Target.setAutoAttach':
        this.#listening = true;
        for (const entry of this.#entries.values()) {
          if (entry.announced) continue;
          const info = await entry.tab.debugger.sendCommand('Target.getTargetInfo').catch(() => null);
          if (info) this.#announce(entry, info.targetInfo);
        }
        return {};
      case 'Target.getTargetInfo':
        return { targetInfo: { targetId: 'eddie-browser', type: 'browser', title: '', url: '', attached: true, canAccessOpener: false } };
      case 'Target.createTarget': {
        const tab = await this.#host.create();
        return { targetId: await this.share(tab) };
      }
      case 'Target.closeTarget': {
        const entry = [...this.#entries.values()].find((e) => e.targetId === params.targetId);
        if (entry) {
          this.unshare(entry.tab);
          this.#host.close(entry.tab);
        }
        return { success: !!entry };
      }
      case 'Target.attachToBrowserTarget':
        return { sessionId: BROWSER };
      case 'Target.attachToTarget': {
        const entry = [...this.#entries.values()].find((e) => e.targetId === params.targetId);
        if (!entry) throw new Error('No target with given id found');
        const { sessionId } = await entry.tab.debugger.sendCommand('Target.attachToTarget', { targetId: entry.targetId, flatten: true });
        entry.extra.add(sessionId);
        return { sessionId };
      }
      case 'Target.detachFromTarget': {
        const entry = [...this.#entries.values()].find((e) => e.extra.has(params.sessionId));
        if (entry) {
          entry.extra.delete(params.sessionId);
          await entry.tab.debugger.sendCommand('Target.detachFromTarget', { sessionId: params.sessionId }).catch(() => {});
          this.#send({ method: 'Target.detachedFromTarget', sessionId: BROWSER, params: { sessionId: params.sessionId, targetId: entry.targetId } });
        }
        return {};
      }
      case 'Target.activateTarget':
        return {};
      default:
        throw new Error(`Nicht erlaubt: ${method}`);
    }
  }

  async #page(sessionId: string, method: string, params: any): Promise<object> {
    const entry = [...this.#entries.values()].find((e) => e.sessionId === sessionId || e.children.has(sessionId) || e.extra.has(sessionId));
    if (!entry) throw new Error('Session with given id not found.');
    if (method.startsWith('Browser.')) return this.#browser(method);
    if (FORBIDDEN.test(method) || (method.startsWith('Target.') && (!TARGET_OK.has(method) || (method === 'Target.getTargetInfo' && params.targetId)))) throw new Error(`Nicht erlaubt: ${method}`);
    // Dateien dieses PCs öffnet er nie, auch nicht auf diesem Weg
    if (method === 'Page.navigate' && !/^(https?:|about:blank$)/i.test(String(params.url ?? ''))) throw new Error('Nur Webadressen');
    // sonst bekäme der Mensch in diesem Tab keinen Dateidialog mehr
    if (method === 'Page.setInterceptFileChooserDialog') return {};
    if (this.#host.inUse(entry.tab) && /^(Emulation\.|Network\.setUserAgentOverride)/.test(method)) return {};
    if (method === 'Emulation.setDeviceMetricsOverride') entry.emulated = true;
    if (method.startsWith('Input.')) this.#host.acting(entry.tab);
    // Größe und Kennung laufen über eine Sitzung, damit restore() sie auch wieder zurücknehmen kann
    const main = sessionId === entry.sessionId || (entry.extra.has(sessionId) && /^(Emulation\.|Network\.setUserAgentOverride)/.test(method));
    return entry.tab.debugger.sendCommand(method, params, main ? undefined : sessionId);
  }
}
