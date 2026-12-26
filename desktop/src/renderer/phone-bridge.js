// Am Handy ersetzt dies die Brücke der PC-App: Aufrufe gehen an die Handy-App, Antworten kommen hier zurück.
(() => {
  const waiting = new Map();
  const listeners = new Set();
  let next = 1;
  const ask = (kind, method, params) =>
    new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      EddieNative.send(id, kind, method, JSON.stringify(params ?? null));
    });
  window.eddie = {
    platform: 'phone',
    theme: EddieNative.theme(),
    call: (method, params) => ask('call', method, params),
    app: (action, params) => ask('app', action, params),
    on: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
  };
  window.__eddie = {
    done(id, ok, value) {
      const entry = waiting.get(id);
      if (!entry) return;
      waiting.delete(id);
      if (ok) entry.resolve(value);
      else entry.reject(new Error(value));
    },
    event: (name, data) => listeners.forEach((listener) => listener(name, data)),
  };
})();
