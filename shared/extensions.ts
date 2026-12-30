/** Erweiterungen: Verbindungen (MCP), Skills und Plugins, so wie Server und Oberfläche sie austauschen. */

export type ExtensionKind = 'mcp' | 'skill' | 'plugin';

/** ready = erreichbar, login = Anmeldung fehlt, error = geht nicht, unknown = noch nicht geprüft */
export type McpState = 'ready' | 'login' | 'error' | 'unknown';

/** Wie sich eine Web-Verbindung anmeldet: dieselben vier Arten wie bei den eigenen Connectors in Claude */
export type McpAuth = 'oauth' | 'ondemand' | 'key' | 'none';
/** Wie Eddie sich beim Anmelde-Server vorstellt */
export type McpClientKind = 'cimd' | 'dcr' | 'own';
/** sse ist der alte Weg; nur für Server, die nichts anderes können */
export type McpTransport = 'http' | 'sse';
/** In welcher Kopfzeile ein API-Schlüssel mitgeht */
export type McpKeyHeader = 'bearer' | 'authorization' | 'x-api-key' | 'x-auth-token';

/** So viele feste Kopfzeilen erlaubt eine Verbindung, wie in Claude */
export const MAX_HEADERS = 4;

export interface McpHeader {
  name: string;
  value: string;
  /** false = ohne Wert wird die Kopfzeile einfach weggelassen */
  required: boolean;
}

/** Eine eigene Web-Verbindung, so wie der Dialog sie anlegt */
export interface McpDraft {
  name: string;
  url: string;
  transport: McpTransport;
  auth: McpAuth;
  client?: McpClientKind;
  clientId?: string;
  clientSecret?: string;
  apiKey?: string;
  keyHeader?: McpKeyHeader;
  headers?: McpHeader[];
}

/** Was der Server einer Adresse beim Anklopfen über sich verrät */
export interface McpProbe {
  url: string;
  /** Vorschlag für den Namen */
  name: string;
  transport: McpTransport;
  reachable: boolean;
  /** Warum nicht erreichbar */
  detail: string;
  auth: McpAuth;
  client: McpClientKind;
  /** false = nichts erkannt, die Vorauswahl ist geraten */
  detected: boolean;
  /** Die Rückleitungsadresse für einen selbst angelegten OAuth-Client */
  redirect: string;
}

export interface McpInfo {
  name: string;
  type: 'http' | 'stdio';
  /** Adresse oder Befehl */
  target: string;
  state: McpState;
  detail: string;
  tools: number;
  auth: McpAuth | null;
  /** es liegt eine Anmeldung vor, die man wieder lösen kann */
  signedIn: boolean;
}
export interface SkillInfo {
  name: string;
  description: string;
  origin: string;
}

export interface PluginInfo {
  name: string;
  description: string;
  skills: string[];
  servers: string[];
}

export interface Installed {
  servers: McpInfo[];
  skills: SkillInfo[];
  plugins: PluginInfo[];
}

export interface CatalogField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
}

export interface CatalogEntry {
  id: string;
  title: string;
  description: string;
  installed: boolean;
  /** Verbindungen: braucht es eine Anmeldung oder einen Schlüssel? */
  auth?: 'none' | 'login' | 'key';
  fields?: CatalogField[];
  /** true = startet ein Programm auf dem Server */
  local?: boolean;
  target?: string;
}

export interface PluginPreview {
  name: string;
  description: string;
  skills: string[];
  servers: { name: string; target: string; local: boolean }[];
  /** was Eddie bewusst nicht übernimmt, z. B. Hooks */
  ignored: string[];
}

export interface LoginStart {
  done: boolean;
  url: string;
}

/** Ein Befehlsprogramm auf dem Rechner, auf dem Eddie läuft. */
export interface Program {
  name: string;
  path: string;
  /** wozu es da ist; leer, wenn Eddie das Programm nicht kennt */
  label: string;
  /** steht oben; der Rest liegt hinter „Alle anzeigen“ */
  main: boolean;
}

/** Was Eddie mit einem Programm oder einer Verbindung tun soll, in den Worten des Menschen. */
export interface ToolNote {
  kind: 'cli' | 'mcp';
  name: string;
  task: string;
}

export interface ToolsState {
  programs: Program[];
  notes: ToolNote[];
  /** „cli:signal-cli“ → welche Dienste es schon benutzen */
  used: Record<string, string[]>;
}
