# Eddie

Ein persönlicher Assistent, der auf deinem eigenen Rechner läuft: mit dauerhaftem Gedächtnis, Figur am Bildschirmrand,
Anrufen aufs Handy und einem eigenen Browser mit Passwort-Tresor. Das Denken übernimmt Claude (Haiku oder Sonnet) über
deine eigene Anmeldung.

*English: a self-hosted personal assistant with persistent memory, built on the Claude Agent SDK. Desktop (Electron),
Android (fork of [Buddy](https://github.com/ghorbelhamdi/buddy-android)) and a Linux server.*

> Frühe Version für einen einzelnen Menschen. Lies [docs/SICHERHEIT.md](docs/SICHERHEIT.md), bevor du Eddie Zugänge gibst.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `server/` | Eddie selbst: Chat, Gehirn, Erinnerungen, Wächter, Anrufe, Tresor und Browser |
| `desktop/` | PC-App (Windows): Dock an der Bildschirmkante, große App, eigener Browser, schnelle Fragen mit „Lokal Claude“, PC-Bedienung; kann selbst Server sein |
| `android/` | Handy-App auf Basis von Buddy, siehe [docs/HANDY.md](docs/HANDY.md) |
| `shared/` | Protokoll zwischen Server und Apps, Eddies Figur |
| `install/` | Einrichtung eines Linux-Servers, Bau der Handy-App |

## Schnell ausprobieren (PC als Server)

Voraussetzungen: Node ab 24, eine Claude-Anmeldung (`claude` einmal starten und anmelden).

```bash
npm install
npm run desktop
```

In der App „Diesen PC als Server verwenden“ wählen.

## Der Browser

Die PC-App bringt unter „Browser“ einen richtigen Browser mit (Chromium, über Electron): Tabs, Verlauf, Lesezeichen,
Downloads, PDF, Passwörter, als Standardbrowser einstellbar (Menü → „Als Standardbrowser festlegen“). Deine Tabs sind privat, Eddie sieht nur seine
eigenen und die, die du ihm freigibst. Was nicht geht: Chrome-Erweiterungen und Videodienste mit Kopierschutz (Netflix,
Disney+ und ähnliche).

## Eigener Server (Linux)

[docs/SERVER.md](docs/SERVER.md) führt von der leeren Festplatte bis zum gekoppelten Handy.

## Befehle

```bash
npm run eddie -- pair      # Gerät koppeln (Code und QR)
npm run eddie -- doctor    # prüfen, ob alles bereit ist
npm run check              # Typen und Tests
```

## Anmeldung bei Claude

Eddie speichert keine Claude-Zugangsdaten. Er startet das unveränderte Claude-Code-Programm, das deine Anmeldung nutzt.
Jede Person braucht ihre eigene; teile deinen Server nicht mit anderen. Alternativ funktioniert ein eigener API-Schlüssel
(`ANTHROPIC_API_KEY`).

## Lizenz

[Apache-2.0](LICENSE). Die Android-App enthält Buddy (Apache-2.0) und dessen Bestandteile mit eigenen Lizenzen, siehe
[NOTICE](NOTICE). Die Figur, Icons und Stildateien sind eigener Code.
