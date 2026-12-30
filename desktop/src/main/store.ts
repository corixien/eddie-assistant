/** Einstellungen der PC-App. Das Zugangstoken liegt mit Windows verschlüsselt (safeStorage). */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AskLevel } from '../../../server/src/agent/policy.ts';
import { DEFAULT_AVATAR, normalizeAvatar, type Avatar } from '../../../shared/avatar.ts';

export interface DesktopSettings {
  mode: 'unset' | 'remote' | 'local';
  url: string;
  token: string;
  deviceName: string;
  dock: { edge: 'left' | 'right'; y: number | null; visible: boolean };
  pinned: boolean;
  autostart: boolean;
  /** darf der Server diesen PC bedienen (jede Aktion wird bestätigt) */
  allowControl: boolean;
  /** dürfen die eigenen Geräte diesen PC sehen und steuern */
  allowRemote: boolean;
  backupCopy: boolean;
  lastBackup: number;
  localModel: string;
  /** wann Claude Code auf diesem PC nachfragt; nur hier am PC umstellbar, nicht aus der Ferne */
  localAsk: AskLevel;
  /** „Fragen“ in der Claude-App öffnen statt in Eddie */
  quickInApp: boolean;
  /** zuletzt vom Server gemeldet, damit die Figur sofort richtig aussieht */
  avatar: Avatar;
}

export interface Crypter {
  isAvailable(): boolean;
  encrypt(text: string): string;
  decrypt(data: string): string;
}

const DEFAULTS: DesktopSettings = {
  mode: 'unset',
  url: '',
  token: '',
  deviceName: '',
  dock: { edge: 'right', y: null, visible: true },
  pinned: false,
  autostart: false,
  allowControl: true,
  allowRemote: true,
  backupCopy: true,
  lastBackup: 0,
  localModel: 'claude-haiku-5-5',
  localAsk: 'risky',
  quickInApp: false,
  avatar: DEFAULT_AVATAR,
};

export class Store {
  #file: string;
  #crypter: Crypter;
  value: DesktopSettings;

  constructor(file: string, crypter: Crypter) {
    this.#file = file;
    this.#crypter = crypter;
    let saved: any = {};
    if (existsSync(file)) {
      try {
        saved = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        saved = {};
      }
    }
    this.value = { ...DEFAULTS, ...saved, dock: { ...DEFAULTS.dock, ...saved.dock }, avatar: normalizeAvatar(saved.avatar) };
    if (this.value.token) {
      try {
        this.value.token = crypter.decrypt(this.value.token);
      } catch {
        this.value.token = '';
        this.value.mode = 'unset';
      }
    }
  }

  save(patch: Partial<DesktopSettings> = {}): void {
    this.value = { ...this.value, ...patch };
    if (this.value.token && !this.#crypter.isAvailable()) throw new Error('Windows kann das Token gerade nicht verschlüsseln');
    const out = { ...this.value, token: this.value.token ? this.#crypter.encrypt(this.value.token) : '' };
    mkdirSync(dirname(this.#file), { recursive: true });
    writeFileSync(`${this.#file}.tmp`, JSON.stringify(out, null, 2));
    renameSync(`${this.#file}.tmp`, this.#file);
  }
}
