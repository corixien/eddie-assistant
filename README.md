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
| `desktop/` | PC-App (Windows): Dock an der Bildschirmkante, große App, eigener Browser, Claude Code für diesen PC, claude.ai unter „Fragen“; kann selbst Server sein |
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

## Drei Wege

An Eddies Figur am Bildschirmrand wählst du, mit wem du gerade arbeitest, am PC und am Handy:

| Weg | Wofür | Am PC | Am Handy |
| --- | --- | --- | --- |
| **Eddie** | Assistent mit dauerhaftem Gedächtnis, läuft auf deinem Server | Strg+Alt+A | Figur → Eddie |
| **Claude Code** | den Rechner bedienen: Einstellungen, Programme, Dateien | Strg+Alt+C | Figur → Claude Code (auf dem Handy selbst, oder „Am PC“) |
| **Fragen** | kurze Fragen, die als normale Chats in deiner Liste auf claude.ai stehen | Strg+Alt+F | Figur → Fragen (öffnet die Claude-App) |

Claude Code und Fragen sind nicht Eddie: Ihre Chats gehen nicht an seinen Server und nicht in sein Gedächtnis.
Am PC stehen alle drei als Reiter in der Leiste am Bildschirmrand und im Chat der großen App; claude.ai läuft dabei
direkt in Eddie, ohne eigenes Fenster.

## Quellen

Unter **Quellen** steht jeder Dienst genau einmal: Messenger, Mail, Schulportale, Dayloop, Kalender, Stundenplan. Antippen
öffnet seine Seite (ein Tab je Dienst, derselbe, den Eddie benutzt) oder die Original-App; das Zahnrad stellt ein, ob er
in der Zusammenfassung steht und was Eddie dort tun soll. **Zusammenfassen** (auch einmal am Morgen) liest alles durch,
markiert es als gelesen und schlägt vor, was zu tun ist. Geht eine Verbindung oder ein Programm, nimmt Eddie das statt
der Webseite. Gefragt wirst du, bevor etwas rausgeht: Senden, Löschen, Abgeben, Kaufen.

## Skills

Im Chat mit Eddie zeigt **/** die Skills: `/zusammenfassen`, `/morgen`, `/aufräumen`, `/antworten`, `/quelle`, `/merken`,
`/skill`, `/plan`, `/todo`. Jeder beschreibt, was Eddie tut und wie das Ergebnis aussehen soll. Sie liegen unter
**Gehirn → Skills**: Du kannst sie dort ändern, oder du sagst Eddie, was er anders machen soll.

## Der Browser

Die PC-App bringt unter **Quellen → Browser** einen richtigen Browser mit (Chromium, über Electron): Tabs, Verlauf,
Lesezeichen, Downloads, PDF, Passwörter. Er ist für deine Quellen da und hat ein einziges Profil: Eddie benutzt dieselben
Tabs und Anmeldungen wie du. Bank- und Bezahlseiten sieht er nie, Passwörter auch nicht. Was nicht geht:
Chrome-Erweiterungen und Videodienste mit Kopierschutz (Netflix, Disney+ und ähnliche).

Unter **Quellen → CLI & MCP** stehen die Befehlsprogramme des Rechners und Eddies Verbindungen; zu jedem kannst du ihm
sagen, was er damit tun soll.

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
