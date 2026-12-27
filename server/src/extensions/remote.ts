/** Die Leitung zu einer Web-Verbindung, und das Anklopfen an einer neuen Adresse. */
import { discoverOAuthProtectedResourceMetadata, discoverOAuthServerInfo, extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import type { McpHeader, McpKeyHeader, McpProbe, McpTransport } from '../../../shared/extensions.ts';
import { MAX_HEADERS } from '../../../shared/extensions.ts';
import type { Fetch } from './github.ts';

export function remoteTransport(url: string, transport: McpTransport | undefined, headers: Record<string, string> | undefined) {
  const options = { requestInit: { headers } };
  return transport === 'sse' ? new SSEClientTransport(new URL(url), options) : new StreamableHTTPClientTransport(new URL(url), options);
}

/** https überall, http nur auf diesem Rechner und im eigenen Netz. */
export function checkedUrl(text: unknown): URL {
  let url: URL;
  try {
    url = new URL(String(text ?? '').trim());
  } catch {
    throw new Error('Das ist keine Adresse');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('Die Adresse muss mit https:// beginnen (http nur im eigenen Netz)');
  return url;
}

export const transportFor = (url: URL): McpTransport => (/\/sse\/?$/i.test(url.pathname) ? 'sse' : 'http');

// Kopfzeilen, die die Leitung selbst setzt
const RESERVED = /^(host|content-length|content-type|connection|transfer-encoding|accept|mcp-session-id|mcp-protocol-version)$/i;

/** API-Schlüssel und feste Kopfzeilen eines Dialogs zu dem, was bei jeder Anfrage mitgeht. */
export function fixedHeaders(input: { apiKey?: unknown; keyHeader?: unknown; headers?: unknown }, oauth: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (name: string, value: string) => {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,80}$/.test(name)) throw new Error(`„${name.slice(0, 40)}“ ist kein gültiger Name für eine Kopfzeile`);
    if (RESERVED.test(name)) throw new Error(`Die Kopfzeile ${name} setzt Eddie selbst`);
    if (/[\r\n\0]/.test(value) || value.length > 8000) throw new Error(`Der Wert für ${name} geht so nicht`);
    if (Object.keys(out).some((k) => k.toLowerCase() === name.toLowerCase())) throw new Error(`Die Kopfzeile ${name} ist doppelt`);
    out[name] = value;
  };

  const key = String(input.apiKey ?? '').trim();
  if (key) {
    const kind = String(input.keyHeader ?? 'bearer') as McpKeyHeader;
    if (kind === 'x-api-key' || kind === 'x-auth-token') add(kind, key);
    else add('Authorization', kind === 'authorization' ? key : `Bearer ${key}`);
  }

  // früher kam hier ein schlichtes { Name: Wert }
  const list: McpHeader[] = Array.isArray(input.headers)
    ? (input.headers as McpHeader[])
    : Object.entries((input.headers ?? {}) as Record<string, unknown>).map(([name, value]) => ({ name, value: String(value), required: false }));
  const used = list.filter((h) => String(h?.name ?? '').trim());
  if (used.length > MAX_HEADERS) throw new Error(`Höchstens ${MAX_HEADERS} Kopfzeilen`);
  for (const header of used) {
    const name = String(header.name).trim();
    const value = String(header.value ?? '').trim();
    if (oauth && name.toLowerCase() === 'authorization') throw new Error('Authorization gehört bei OAuth der Anmeldung; nimm eine andere Kopfzeile');
    if (value) add(name, value);
    else if (header.required) throw new Error(`Für die Kopfzeile ${name} fehlt der Wert`);
  }
  return out;
}

function suggestName(url: URL, serverName: string): string {
  const slug = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36);
  if (serverName) return slug(serverName);
  const host = url.hostname;
  if (/^[\d.]+$/.test(host) || host === 'localhost') return 'server';
  if (/\.(fastmcp\.app|onrender\.com|workers\.dev|vercel\.app|hf\.space)$/.test(host)) return slug(host.split('.')[0]!);
  const parts = host.split('.').filter((p) => !['mcp', 'api', 'www'].includes(p));
  return slug(parts.at(-2) ?? parts[0] ?? 'server');
}

/** Ein erstes „initialize“ ohne Anmeldung: nur Status, WWW-Authenticate und, wenn offen, der Name des Servers. */
async function knock(url: URL, transport: McpTransport, fetcher: Fetch): Promise<{ response: Response; serverName: string }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15_000);
  try {
    const response = await fetcher(
      url,
      transport === 'sse'
        ? { headers: { accept: 'text/event-stream' }, signal: abort.signal }
        : {
            method: 'POST',
            headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'eddie', version: '0.1.0' } } }),
            signal: abort.signal,
          },
    );
    let serverName = '';
    if (transport === 'http' && response.ok && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (text.length < 64 * 1024) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (value) text += decoder.decode(value, { stream: true });
        serverName = /"serverInfo"\s*:\s*\{[^{}]*?"name"\s*:\s*"([^"\\]{1,80})"/.exec(text)?.[1] ?? '';
        if (done || serverName) break;
      }
      void reader.cancel().catch(() => {});
    } else void response.body?.cancel().catch(() => {});
    return { response, serverName };
  } finally {
    clearTimeout(timer);
  }
}

/** Was verlangt die Adresse, und wie kann man sich anmelden? Liest nur, legt nichts an. */
export async function probe(input: unknown, redirect: string, fetcher: Fetch = fetch): Promise<McpProbe> {
  const url = checkedUrl(input);
  const transport = transportFor(url);
  const base: McpProbe = { url: url.href, name: suggestName(url, ''), transport, reachable: false, detail: '', auth: 'oauth', client: 'cimd', detected: false, redirect };

  let answer;
  try {
    answer = await knock(url, transport, fetcher);
  } catch {
    return { ...base, detail: 'Unter der Adresse meldet sich niemand.' };
  }
  const { response, serverName } = answer;
  const locked = response.status === 401 || response.status === 403;
  if (!locked && !response.ok) return { ...base, detail: `Der Server antwortet mit ${response.status}. Ist das die Adresse des MCP-Endpunkts?` };

  const resourceMetadataUrl = locked ? extractWWWAuthenticateParams(response).resourceMetadataUrl : undefined;
  const fetchFn = fetcher as Fetch;
  const resource = await discoverOAuthProtectedResourceMetadata(url, { resourceMetadataUrl }, fetchFn).catch(() => null);
  const oauth = await discoverOAuthServerInfo(url.href, { resourceMetadataUrl, fetchFn })
    .then((info) => info.authorizationServerMetadata ?? null)
    .catch(() => null);
  const methods = (oauth as { token_endpoint_auth_methods_supported?: string[] } | null)?.token_endpoint_auth_methods_supported ?? [];
  const cimd = (oauth as { client_id_metadata_document_supported?: boolean } | null)?.client_id_metadata_document_supported === true && methods.includes('none');

  return {
    ...base,
    name: suggestName(url, serverName),
    reachable: true,
    detected: true,
    // gesperrt ohne Anmelde-Server heißt: hier will jemand einen Schlüssel
    auth: locked ? (oauth ? 'oauth' : 'key') : resource ? 'ondemand' : 'none',
    client: cimd ? 'cimd' : oauth?.registration_endpoint ? 'dcr' : oauth ? 'own' : 'cimd',
  };
}
