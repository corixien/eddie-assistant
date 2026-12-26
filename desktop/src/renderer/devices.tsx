/** Geräte: koppeln und entfernen, Schalter der PCs, Fernsteuerung des Servers. */
import { useState } from 'react';
import { app, call, errorText, onPhone, useServer, when, type AppState } from './api.ts';
import type { Status } from '../../../shared/protocol.ts';
import { ask } from './select.tsx';
import { Icon, IconButton } from './ui.tsx';

export function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange(value: boolean): void; disabled?: boolean }) {
  return (
    <label className="setting">
      <span>
        {label}
        {hint && <span className="ob-muted small block">{hint}</span>}
      </span>
      <input type="checkbox" className="switch" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export interface PcSettings {
  name: string;
  autostart: boolean;
  dockVisible: boolean;
  allowControl: boolean;
  allowRemote: boolean;
  hosting: boolean;
}

/** Die Schalter eines anderen PCs, z. B. vom Handy aus. */
export function PcCard({ id, name, changed }: { id: string; name: string; changed?(): void }) {
  const pc = useServer<PcSettings>('pc.settings', { id });
  const [error, setError] = useState<string | null>(null);
  const set = async (patch: Partial<PcSettings>) => {
    try {
      await call('pc.settings', { id, patch });
      setError(null);
      // der PC meldet sich nach dem Umschalten kurz neu an
      setTimeout(() => void pc.reload().then(changed), 900);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const s = pc.data;
  return (
    <section className="ob-card form">
      <h3>{name}</h3>
      {(error || pc.error) && <p className="note danger">{error ?? pc.error}</p>}
      {s && (
        <>
          <Toggle label="Fernsteuerung dieses PCs" hint="Du siehst und bedienst ihn von deinen anderen Geräten." checked={s.allowRemote} onChange={(v) => void set({ allowRemote: v })} />
          <Toggle label="Eddie darf diesen PC bedienen" hint="Jede Aktion wird vorher bestätigt." checked={s.allowControl} onChange={(v) => void set({ allowControl: v })} />
          <Toggle label="Figur am Bildschirmrand" checked={s.dockVisible} onChange={(v) => void set({ dockVisible: v })} />
          <Toggle label="Mit Windows starten" checked={s.autostart} onChange={(v) => void set({ autostart: v })} />
        </>
      )}
    </section>
  );
}

export function ServerRemote() {
  const settings = useServer<{ allowTerminal: boolean }>('settings.get', undefined, ['settings']);
  if (!settings.data) return null;
  return (
    <Toggle
      label="Fernsteuerung über den Server"
      hint="Bildschirm und Befehlszeile für deine gekoppelten Geräte."
      checked={settings.data.allowTerminal}
      onChange={(v) => void call('settings.set', { patch: { allowTerminal: v } }).then(() => settings.reload())}
    />
  );
}

export function Devices({ state, publicUrl }: { state: AppState; publicUrl: React.ReactNode }) {
  const status = useServer<Status>('status.get', undefined, ['devices', 'settings']);
  const [pairing, setPairing] = useState<{ code: string; url: string; qr: string; minutes: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const s = status.data;
  const others = s?.devices.filter((d) => d.kind === 'pc' && d.online && d.name !== state.deviceName) ?? [];
  return (
    <>
      {error && <p className="note danger">{error}</p>}
      {status.error && <p className="note danger">{status.error}</p>}
      <section className="ob-card form">
        <div className="view-head">
          <h3>Gekoppelte Geräte</h3>
          <button className="ob-btn" data-size="sm" onClick={() => void call('pair.create').then(setPairing, (e) => setError(errorText(e)))}>
            <Icon name="plus" />
            Gerät koppeln
          </button>
        </div>
        <div className="list">
          {s?.devices.map((d) => (
            <div key={d.id} className="row-item">
              <Icon name={d.kind === 'phone' ? 'phone' : 'monitor'} />
              <div className="grow">
                <div>{d.name}</div>
                <div className="ob-muted small">{d.online ? 'verbunden' : `zuletzt ${when(d.lastSeen)}`}</div>
              </div>
              <span className={`level ${d.online ? 'ok' : 'list'}`} />
              <IconButton
                icon="trash"
                label="Gerät entfernen"
                onClick={() =>
                  void ask(`„${d.name}“ entfernen? Es muss danach neu gekoppelt werden.`, 'Entfernen').then((yes) => yes && call('devices.remove', { id: d.id }).then(() => status.reload()))
                }
              />
            </div>
          ))}
        </div>
        {pairing && (
          <div className="ob-card pairing">
            <img src={pairing.qr} alt="QR-Code zum Koppeln" />
            <div>
              <p>Mit der Eddie-App am Handy scannen, oder eingeben:</p>
              <p>
                <strong>{pairing.url}</strong>
              </p>
              <p className="code-big">{pairing.code}</p>
              <p className="ob-muted small">Gilt {pairing.minutes} Minuten, einmal.</p>
              {pairing.url.includes('127.0.0.1') && <p className="note">Diese Adresse erreicht nur diesen PC. Für das Handy „im Heimnetz“ einschalten oder eine öffentliche Adresse eintragen.</p>}
              <button className="ob-btn" data-size="sm" onClick={() => setPairing(null)}>
                Fertig
              </button>
            </div>
          </div>
        )}
      </section>
      {onPhone() && (
        <section className="ob-card form">
          <h3>Dieses Handy</h3>
          <p className="ob-muted small">Verbindung, Rechte, Figur am Rand, Ruhe-Modi und Lokal Claude.</p>
          <div className="row">
            <button className="ob-btn" data-size="sm" onClick={() => void app('native.setup')}>
              Handy-Einstellungen
            </button>
          </div>
        </section>
      )}
      {others.map((d) => (
        <PcCard key={d.id} id={d.id} name={d.name} />
      ))}
      <section className="ob-card form">
        <h3>Server</h3>
        {s && (
          <p className="ob-muted small ob-num">
            Eddie {s.version} · läuft seit {Math.floor(s.uptime / 3600)} h {Math.floor((s.uptime % 3600) / 60)} min
          </p>
        )}
        <ServerRemote />
        {publicUrl}
      </section>
    </>
  );
}
