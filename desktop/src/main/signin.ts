/**
 * Die Rückkehr von einer Anmeldeseite im Standardbrowser. Läuft der Server auf diesem PC, nimmt er sie selbst an
 * (der Port ist dann belegt); sonst fängt dieser PC sie auf und reicht sie weiter.
 */
import { createServer, type Server } from 'node:http';

let waiting: Server | null = null;

export function catchReturn(authorize: string, forward: (query: string) => Promise<unknown>): Promise<void> {
  waiting?.close();
  waiting = null;
  const target = new URL(authorize).searchParams.get('redirect_uri');
  const back = target ? new URL(target) : null;
  if (!back || back.hostname !== 'localhost' || !back.port) return Promise.resolve();

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', back);
    if (request.method !== 'GET' || url.pathname !== back.pathname || !url.search) return void response.writeHead(404).end();
    const done = (status: number, text: string) => {
      response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
      response.end(text);
      server.close();
    };
    forward(url.search.slice(1)).then(
      () => done(200, 'Angemeldet. Du kannst den Tab schließen und zu Eddie zurückgehen.'),
      (error) => done(400, `Die Anmeldung hat nicht geklappt: ${(error as Error).message}`),
    );
  });
  return new Promise((resolve) => {
    server.once('error', () => resolve());
    server.listen(Number(back.port), '127.0.0.1', () => {
      waiting = server;
      setTimeout(() => server.close(), 10 * 60_000).unref();
      resolve();
    });
  });
}
