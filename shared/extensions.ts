/** Erweiterungen: Verbindungen (MCP), Skills und Plugins, so wie Server und Oberfläche sie austauschen. */

export type ExtensionKind = 'mcp' | 'skill' | 'plugin';

/** ready = erreichbar, login = Anmeldung fehlt, error = geht nicht, unknown = noch nicht geprüft */
export type McpState = 'ready' | 'login' | 'error' | 'unknown';

export interface McpInfo {
  name: string;
  type: 'http' | 'stdio';
  /** Adresse oder Befehl */
  target: string;
  state: McpState;
  detail: string;
  tools: number;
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
  /** true = die Anmeldeseite ist in Eddies Browser offen */
  inBrowser: boolean;
  url: string;
}
