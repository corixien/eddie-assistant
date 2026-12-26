/** Verbindungen, die man mit einem Knopf hinzufügt, und die Suche im öffentlichen MCP-Verzeichnis. */
import type { CatalogEntry, CatalogField } from '../../../shared/extensions.ts';
import type { McpServerSetting } from '../config.ts';
import type { Fetch } from './github.ts';
import { slug } from './skills.ts';

export interface McpTemplate {
  entry: Omit<CatalogEntry, 'installed'>;
  /** Vorschlag für den Namen der Verbindung */
  name: string;
  server: McpServerSetting;
  /** wohin die ausgefüllten Felder gehören */
  fill: { field: string; into: 'header' | 'env'; key: string; template?: string }[];
}

const web = (name: string, title: string, description: string, url: string, auth: 'none' | 'login' = 'login'): McpTemplate => ({
  entry: { id: `eddie:${name}`, title, description, auth, target: url },
  name,
  server: { type: 'http', url, allow: [] },
  fill: [],
});

const withKey = (template: McpTemplate, label: string): McpTemplate => ({
  ...template,
  entry: { ...template.entry, auth: 'key', fields: [{ name: 'key', label, secret: true, required: true }] },
  fill: [{ field: 'key', into: 'header', key: 'Authorization', template: 'Bearer {value}' }],
});

export const RECOMMENDED: McpTemplate[] = [
  web('notion', 'Notion', 'Seiten und Datenbanken lesen und bearbeiten', 'https://mcp.notion.com/mcp'),
  web('linear', 'Linear', 'Aufgaben und Projekte', 'https://mcp.linear.app/mcp'),
  web('todoist', 'Todoist', 'Aufgabenlisten und Fristen', 'https://ai.todoist.net/mcp'),
  withKey(web('github', 'GitHub', 'Ablagen, Issues und Pull Requests', 'https://api.githubcopilot.com/mcp/'), 'Persönliches Zugriffstoken (github.com/settings/tokens)'),
  web('canva', 'Canva', 'Designs suchen und erstellen', 'https://mcp.canva.com/mcp'),
  web('atlassian', 'Atlassian', 'Jira und Confluence', 'https://mcp.atlassian.com/v1/mcp'),
  web('vercel', 'Vercel', 'Projekte und Deployments', 'https://mcp.vercel.com'),
  web('sentry', 'Sentry', 'Fehlermeldungen aus Apps', 'https://mcp.sentry.dev/mcp'),
  web('tavily', 'Tavily', 'Websuche mit Zusammenfassungen', 'https://mcp.tavily.com/mcp/'),
  web('huggingface', 'Hugging Face', 'Modelle, Datensätze und Spaces durchsuchen', 'https://huggingface.co/mcp', 'none'),
  web('deepwiki', 'DeepWiki', 'Fragen zu GitHub-Projekten beantworten', 'https://mcp.deepwiki.com/mcp', 'none'),
  web('context7', 'Context7', 'Aktuelle Doku zu Programmbibliotheken', 'https://mcp.context7.com/mcp', 'none'),
  web('microsoft-learn', 'Microsoft Learn', 'Offizielle Microsoft-Doku durchsuchen', 'https://learn.microsoft.com/api/mcp', 'none'),
  web('cloudflare-docs', 'Cloudflare Doku', 'Cloudflare-Doku durchsuchen', 'https://docs.mcp.cloudflare.com/mcp', 'none'),
];

const PACKAGE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const VERSION = /^[\w.+-]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,80}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,80}$/;

/** Ein Eintrag aus registry.modelcontextprotocol.io, so weit Eddie ihn nutzen kann (Web-Adresse oder npm-Paket). */
export function fromRegistry(server: any): McpTemplate | null {
  const id = String(server?.name ?? '');
  const name = slug(id.split('/').pop() ?? '').slice(0, 40);
  if (!id || !name) return null;
  const title = String(server.title || id);
  const description = String(server.description ?? '').slice(0, 240);
  const fields: CatalogField[] = [];
  const fill: McpTemplate['fill'] = [];

  const remote = (server.remotes ?? []).find((r: any) => r.type === 'streamable-http' && /^https:\/\//.test(String(r.url)) && !String(r.url).includes('{'));
  if (remote) {
    for (const header of remote.headers ?? []) {
      const key = String(header.name ?? '');
      if (!HEADER_NAME.test(key) || !(header.isRequired || header.isSecret)) continue;
      const template = typeof header.value === 'string' && header.value.includes('{') ? String(header.value).replace(/\{[^}]*\}/, '{value}') : undefined;
      fields.push({ name: key, label: String(header.description || key).slice(0, 120), secret: true, required: !!header.isRequired });
      fill.push({ field: key, into: 'header', key, template });
    }
    return { entry: { id: `registry:${id}`, title, description, auth: fields.length ? 'key' : 'login', fields, target: String(remote.url) }, name, server: { type: 'http', url: String(remote.url), allow: [] }, fill };
  }

  const pkg = (server.packages ?? []).find((p: any) => p.registryType === 'npm' && (p.transport?.type ?? 'stdio') === 'stdio');
  if (!pkg || !PACKAGE.test(String(pkg.identifier)) || (pkg.version && !VERSION.test(String(pkg.version)))) return null;
  // Pflichtangaben auf der Befehlszeile kann Eddie nicht erraten
  if ((pkg.packageArguments ?? []).some((a: any) => a.isRequired)) return null;
  for (const env of pkg.environmentVariables ?? []) {
    const key = String(env.name ?? '');
    if (!ENV_NAME.test(key) || !(env.isRequired || env.isSecret)) continue;
    fields.push({ name: key, label: String(env.description || key).slice(0, 120), secret: !!env.isSecret, required: !!env.isRequired });
    fill.push({ field: key, into: 'env', key });
  }
  const spec = `${pkg.identifier}${pkg.version ? `@${pkg.version}` : ''}`;
  return {
    entry: { id: `registry:${id}`, title, description, auth: fields.length ? 'key' : 'none', fields, local: true, target: `npx ${spec}` },
    name,
    server: { type: 'stdio', command: 'npx', args: ['-y', spec], allow: [] },
    fill,
  };
}

export async function searchRegistry(query: string, fetcher: Fetch = fetch): Promise<McpTemplate[]> {
  const url = `https://registry.modelcontextprotocol.io/v0/servers?search=${encodeURIComponent(query.slice(0, 80))}&limit=30&version=latest`;
  const response = await fetcher(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Das MCP-Verzeichnis antwortet mit ${response.status}`);
  const data: any = await response.json();
  return (data.servers ?? []).map((s: any) => fromRegistry(s.server)).filter((t: McpTemplate | null): t is McpTemplate => !!t);
}

/** Die ausgefüllten Felder in die Einstellung eintragen. */
export function fillTemplate(template: McpTemplate, values: Record<string, unknown>): McpServerSetting {
  const server: any = structuredClone(template.server);
  for (const slot of template.fill) {
    const value = String(values[slot.field] ?? '').trim();
    const field = template.entry.fields?.find((f) => f.name === slot.field);
    if (!value) {
      if (field?.required) throw new Error(`Es fehlt: ${field.label}`);
      continue;
    }
    if (/[\r\n]/.test(value) || value.length > 4000) throw new Error(`Ungültiger Wert: ${field?.label ?? slot.field}`);
    const filled = slot.template ? slot.template.replace('{value}', value.replace(/^Bearer\s+/i, '')) : value;
    const target = slot.into === 'header' ? 'headers' : 'env';
    server[target] = { ...server[target], [slot.key]: filled };
  }
  return server;
}
