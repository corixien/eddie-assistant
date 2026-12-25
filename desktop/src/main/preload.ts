import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('eddie', {
  call: (method: string, params?: unknown) => ipcRenderer.invoke('eddie:call', method, params),
  app: (action: string, params?: unknown) => ipcRenderer.invoke('eddie:app', action, params),
  on: (listener: (name: string, data: unknown) => void) => {
    const handler = (_event: unknown, name: string, data: unknown) => listener(name, data);
    ipcRenderer.on('eddie:event', handler);
    return () => ipcRenderer.removeListener('eddie:event', handler);
  },
});
