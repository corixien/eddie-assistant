/**
 * Anmeldung bei Verbindungen (OAuth mit PKCE, wie im MCP-Standard). Die Schlüssel liegen im geschützten Ordner
 * secrets/, den das Modell weder lesen noch schreiben darf.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';

/** Damit erkennt ein Anmelde-Server Eddie ohne Registrierung (Client ID Metadata Document, oauth/client.json). */
export const CLIENT_METADATA_URL = 'https://cdn.jsdelivr.net/gh/corixien/eddie-assistant@main/oauth/client.json';

export interface OAuthRecord {
  redirect?: string;
  client?: OAuthClientInformationMixed;
  /** true = `client` hat der Mensch selbst beim Anbieter angelegt */
  own?: boolean;
  /** API-Schlüssel und feste Kopfzeilen dieser Verbindung */
  headers?: Record<string, string>;
  tokens?: OAuthTokens;
  savedAt?: number;
  verifier?: string;
  state?: string;
}

export class OAuthStore implements OAuthClientProvider {
  #file: string;
  #redirect: string;
  /** Wohin der Mensch zum Anmelden muss; gesetzt, wenn auth() 'REDIRECT' meldet. */
  authorizeUrl: URL | null = null;
  /** Genutzt nur, wenn der Anmelde-Server diesen Weg anbietet; sonst registriert sich Eddie. */
  clientMetadataUrl: string | undefined;

  constructor(file: string, redirect: string, clientMetadataUrl?: string) {
    this.#file = file;
    this.#redirect = redirect;
    this.clientMetadataUrl = clientMetadataUrl;
  }

  read(): OAuthRecord {
    if (!existsSync(this.#file)) return {};
    try {
      return JSON.parse(readFileSync(this.#file, 'utf8'));
    } catch {
      return {};
    }
  }

  write(patch: Partial<OAuthRecord>): void {
    writeFileSync(this.#file, JSON.stringify({ ...this.read(), ...patch }), { mode: 0o600 });
  }

  forget(): void {
    rmSync(this.#file, { force: true });
  }

  get redirectUrl(): string {
    return this.#redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return { client_name: 'Eddie', redirect_uris: [this.#redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
  }

  state(): string {
    const state = randomBytes(24).toString('base64url');
    this.write({ state });
    return state;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const record = this.read();
    return record.own || record.redirect === this.#redirect ? record.client : undefined;
  }

  saveClientInformation(client: OAuthClientInformationMixed): void {
    const record = this.read();
    // eine selbst eingetragene Client-ID wird nie still durch eine andere ersetzt
    if (record.own && record.client?.client_id !== client.client_id) throw new Error('Die eingetragene Client-ID gehört zu einem anderen Anmelde-Server');
    this.write({ client, redirect: this.#redirect });
  }

  tokens(): OAuthTokens | undefined {
    return this.read().tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    const before = this.read().tokens;
    this.write({ tokens: { ...tokens, refresh_token: tokens.refresh_token ?? before?.refresh_token }, savedAt: Date.now() });
  }

  redirectToAuthorization(url: URL): void {
    this.authorizeUrl = url;
  }

  saveCodeVerifier(verifier: string): void {
    this.write({ verifier });
  }

  codeVerifier(): string {
    const verifier = this.read().verifier;
    if (!verifier) throw new Error('Die Anmeldung wurde nicht hier begonnen');
    return verifier;
  }
}
