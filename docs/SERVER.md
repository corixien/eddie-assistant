# Eddie auf dem alten Rechner einrichten

Du brauchst: den Rechner (64 Bit, ab 8 GB RAM), ein Netzwerkkabel, einen USB-Stick ab 2 GB und etwa eine Stunde.
**Die Installation von Linux löscht den Rechner.** Sichere vorher, was du behalten willst.

## 1. Debian installieren

1. Auf deinem PC das Abbild „netinst, amd64“ von <https://www.debian.org/distrib/> laden.
2. Mit [Rufus](https://rufus.ie) oder balenaEtcher auf den USB-Stick schreiben.
3. Alten Rechner vom Stick starten (beim Einschalten meist F12, F11 oder F8).
4. Im Installer:
   - Rechnername: `eddie`
   - Festplatte: „Geführt, gesamte Platte“. Mit Verschlüsselung (LUKS) ist alles geschützt, aber nach jedem Stromausfall
     musst du das Passwort **am Rechner** tippen. Ohne Verschlüsselung startet er allein; wer dann die Platte hat,
     kann auch den Tresor öffnen, denn sein Schlüssel liegt darauf.
   - Softwareauswahl: „SSH-Server“ und „Standard-Systemwerkzeuge“, dazu auf Wunsch „Xfce“.
5. Im BIOS „Nach Stromausfall wieder einschalten“ (Restore on AC Power Loss) aktivieren.

## 2. Eddie installieren

Am Rechner oder per `ssh dein-name@eddie` anmelden:

```bash
curl -fsSL https://raw.githubusercontent.com/corixien/eddie-assistant/main/install/install-server.sh -o install-server.sh
```

```bash
sudo bash install-server.sh
```

Mit `--signal` wird zusätzlich signal-cli eingerichtet.

## 3. Claude anmelden

```bash
sudo -u eddie -H claude
```

Darin `/login` eingeben, den Link auf deinem PC öffnen, anmelden und den Code zurückkopieren. Danach `/exit`.

## 4. Von unterwegs erreichbar machen

Tailscale-Konto anlegen (<https://tailscale.com>, kostenlos), dann:

```bash
sudo tailscale up
```

```bash
sudo tailscale funnel --bg 4517
```

Beim ersten Mal führt ein Link durch das Freischalten von Funnel. Die angezeigte Adresse
(`https://eddie.….ts.net`) trägst du ein:

```bash
sudo -u eddie -H nano /home/eddie/.eddie/settings.json
```

```json
{ "publicUrl": "https://eddie.dein-netz.ts.net" }
```

(die übrigen Zeilen stehen lassen) und dann `sudo systemctl restart eddie`.

Funnel macht Eddie aus dem Internet erreichbar. Zugang hat nur, wer ein gekoppeltes Gerät besitzt; Kopplungscodes
gelten einmal und zehn Minuten.

**Umziehen ohne neu zu koppeln:** den Datenordner (`.eddie`) mitnehmen und dem neuen Rechner in Tailscale denselben
Namen geben wie dem alten (vorher den alten umbenennen). Dann bleibt auch die Adresse gleich.

## 5. Prüfen und koppeln

```bash
eddie doctor --claude
```

```bash
eddie pair
```

Den QR-Code mit der Eddie-App am Handy scannen, oder Adresse und Code in der PC-App eingeben. Der Passwort-Tresor braucht
keine Einrichtung: Er legt sich beim ersten gespeicherten Zugang selbst an.

## Bildschirm fernsteuern

Hat der Rechner eine Oberfläche, kannst du ihn aus der App unter **Remote Control → Bildschirm** ansehen und bedienen,
auch vom Handy.
Das geht mit **X11** (zum Beispiel XFCE oder „GNOME on Xorg“), nicht mit Wayland. Eddie braucht dafür die Erlaubnis
deiner Sitzung. Trage diesen Befehl in den Autostart deines Desktop-Benutzers ein:

```bash
xhost +SI:localuser:eddie
```

Und ergänze in `/home/eddie/.eddie/settings.json`:

```json
"screen": { "display": ":0" }
```

Danach `sudo systemctl restart eddie`. Die Erlaubnis gibt dem Benutzer `eddie` vollen Zugriff auf diese Sitzung, also
auch Claude, das unter ihm läuft. Richte sie nur auf einem Rechner ein, an dem du selbst nicht arbeitest. Abschalten
lässt sich die Fernsteuerung unter Einstellungen → Geräte oder mit `"allowTerminal": false`.

## Erweiterungen und Programme

Verbindungen (MCP-Server) kommen unter **Quellen → CLI & MCP** dazu, Skills und Plugins unter **Einstellungen →
Erweiterungen**. Unter **CLI & MCP** stehen auch die Befehlsprogramme, die auf dem Rechner mit dem Server gefunden werden.
Zu jedem Programm und jeder Verbindung kannst du eintragen, was Eddie damit tun soll; er kann das auch selbst
vorschlagen, du bestätigst. Verlangt eine Verbindung eine Anmeldung, öffnet sich die Seite im Standardbrowser des Geräts, an dem du sitzt. Die Rückkehr geht an
`http://localhost:<port>/oauth/callback`, also ohne öffentliche Adresse; läuft der Server woanders, fängt die App sie
auf und reicht sie weiter. Verbindungen, die ein Programm starten,
brauchen `npx` bzw. `uvx` auf dem Server.

### Eigener Connector

„Eigenen Connector hinzufügen“ verbindet jeden MCP-Server über seine Adresse, mit denselben Möglichkeiten wie die
Custom Connectors in Claude. Eddie klopft erst an und markiert, was es erkannt hat.

| Anmeldung | Was passiert |
| --- | --- |
| OAuth | Du meldest dich sofort beim Dienst an |
| Bei Bedarf anmelden | Verbindet ohne Anmeldung; „Anmelden“ erscheint, wenn der Dienst danach fragt |
| API-Schlüssel | Geht als `Authorization: Bearer`, `Authorization`, `x-api-key` oder `x-auth-token` mit |
| Ohne Anmeldung | Weder Anmeldung noch Schlüssel |

Bei OAuth stellt sich Eddie auf einem von drei Wegen vor: mit seiner veröffentlichten Kennung
([oauth/client.json](../oauth/client.json), über jsDelivr), durch eigene Registrierung (DCR) oder mit einem Client, den
du beim Dienst selbst angelegt hast (Client-ID, auf Wunsch mit Secret, Rückleitung
`http://localhost:<port>/oauth/callback`). Dazu gehen bis zu vier eigene Request-Header und für alte Server SSE.
Die Anmeldeart lässt sich später nicht ändern: Verbindung entfernen und neu anlegen.

## Eddie in der Claude-App

Unter **Einstellungen → Allgemein → Eddie in der Claude-App** einschalten. Eddie startet dann auf dem Server
[Claude Code Remote Control](https://code.claude.com/docs/en/remote-control), und du findest ihn in der Claude-App und
auf claude.ai unter **Code**: diesen Rechner wählen und schreiben. Die Gespräche liegen auf allen Geräten; Eddie hat
darin sein Gedächtnis, seine Erinnerungen und seine Werkzeuge. Dateien und Befehle des Rechners sind dort gesperrt.

Einmal musst du selbst bestätigen; den passenden Befehl zeigt die App an (auf dem Linux-Server als Benutzer `eddie`):
mit dem Claude-Konto anmelden, dem Ordner vertrauen, „Remote Control“ erlauben, dann mit Strg+C beenden und in der App
**Erneut versuchen**.

- Nötig ist ein Claude-Abo (Pro, Max, Team …). API-Schlüssel und `setup-token` reichen dafür nicht.
- Der Server muss laufen und online sein.
- Die Gespräche liegen, wie alle Claude-Code-Sitzungen mit Remote Control, bei Anthropic.

## Quellen

Alles, was Eddie im Blick hat, steht in beiden Apps unter **Quellen**. Antippen öffnet es, oben links geht es zurück.

- **Webseiten** (Schulmail, Lernplattform, Vertretungsplan …): **+** → **Von Hand** → **Webseite**, oder Eddie im Chat
  darum bitten. Sie öffnen sich als echte Seite in der App. Mit „Eddie behält das im Blick“ sieht er regelmäßig nach;
  ohne den Schalter ist die Seite nur zum Ansehen. Braucht eine Seite eine Anmeldung, melde dich einmal am PC in der
  Quelle an: Eddie liest in diesen Tabs mit, das Passwort sieht er nicht.
- **Dayloop**: unter **Quellen → Dayloop** die Adresse deiner Dayloop-App eintragen. Sie läuft dann ganz in Eddie.
- **Website-MCP** (Dayloop-Fristen und Schulportale für Eddie): am PC unter **Quellen → Kalender** auf **Verbinden**
  oder in den Einstellungen als MCP-Server eintragen. Das verbraucht kein Claude-Kontingent.
- **Gmail** lässt sich in Eddie selbst nicht anmelden (Google sperrt das). Die App zeigt die Liste über Claude, „Gmail
  öffnen“ führt in den normalen Browser.
- **Gmail und Stundenplan (Google Sheets)** laufen über die Verbindungen deines Claude-Kontos. Dafür muss Claude auf dem
  Server mit diesen Rechten angemeldet sein (`claude`, dann `/login`). Jeder Abruf ist ein kurzer Claude-Lauf.
- **Kalender vom Handy** und **Messenger** liefert die Handy-App, siehe [HANDY.md](HANDY.md).

## Messenger verbinden

WhatsApp, Telegram und Discord laufen in Eddies Browser auf dem Server, so wie du sie auf einem zweiten Rechner öffnen
würdest:

1. In der App **Quellen → Browser** öffnen und `web.whatsapp.com` (oder `web.telegram.org`, `discord.com/login`) als
   Adresse eingeben. Die Anmeldung gilt auch für Eddie. Der Tab bleibt offen.
2. Den QR-Code mit der jeweiligen App am Handy scannen.
3. Unter **Quellen** auf **+** → **Von Hand** → WhatsApp (Telegram, Discord) und hinzufügen. Oder Eddie im Chat bitten; er
   richtet die Quelle ein und du bestätigst sie.

Der Wächter sieht sich die Seite dann an (ein schon offener Messenger-Tab wird mitgelesen, sonst öffnet er kurz einen
eigenen) und meldet sich nur, wenn der Titel Ungelesenes anzeigt.
Er öffnet keine Chats. Senden tut Eddie nur nach deinem Ja.

Signal geht über signal-cli (nicht offiziell unterstützt, Signal kann das Konto sperren):

```bash
sudo bash install-server.sh --signal
```

```bash
sudo -u eddie -H signal-cli link -n Eddie
```

Den angezeigten Link als QR-Code darstellen (`qrencode -t ansiutf8 'sgnl://…'`) und in Signal unter „Gekoppelte Geräte“
scannen. Danach unter **Quellen** die Karte Signal hinzufügen.

Läuft auf dem Rechner schon ein signal-cli-Dienst (`signal-cli daemon --http`, zum Beispiel der von OpenBot auf Port
7583), liest Eddie dort mit und sendet darüber; das Programm, das den Dienst gestartet hat, verliert dabei nichts. Gesucht
wird auf Port 7583 und 8080 dieses Rechners, ein anderer Port über `EDDIE_SIGNAL_URL`. Ohne Dienst sucht Eddie
signal-cli im PATH, in den üblichen Ordnern und in OpenBots Ordner. Holt Eddie die Nachrichten so selbst ab, bekommt
OpenBot diese später nicht mehr. Ein Neustart von Eddie ist nach dem Einrichten nicht nötig.

## Sicherung

Gesichert werden Gehirn, Datenbank (Chats, Protokoll, Archiv), Einstellungen sowie offene Tabs und Lesezeichen. Nie
dabei: Passwörter, Tresor, Anmeldungen (Cookies) und die Schlüssel von Verbindungen.

Eddie sichert nachts verschlüsselt nach `/home/eddie/sicherung`. Den Schlüssel **einmal notieren**, ohne ihn ist die
Sicherung wertlos:

```bash
eddie backup-key
```

Für eine zweite Kopie bei GitHub: ein **privates** Repo anlegen, für den Benutzer `eddie` einen SSH-Schlüssel als
Deploy-Key mit Schreibrecht hinterlegen, das Repo nach `/home/eddie/sicherung` klonen und in den Einstellungen
`"backup": { "dir": "/home/eddie/sicherung", "push": true }` setzen. Die PC-App legt zusätzlich eine Kopie auf dem PC ab.

Ist der PC selbst der Server, das private Repo in deinen Benutzerordner klonen und `backup.dir` in
`%USERPROFILE%\.eddie\settings.json` auf diesen Ordner setzen (bei geschlossener App).

## Aktualisieren

```bash
eddie-update
```

## Wenn etwas hakt

| Zeichen | Nachsehen |
| --- | --- |
| Gerät findet den Server nicht | `systemctl status eddie`, `sudo tailscale funnel status` |
| „Claude ist nicht angemeldet“ | Schritt 3 wiederholen |
| Protokoll | `journalctl -u eddie -u eddie-keeper -n 100` |
| „Sandbox des Browsers startet nicht“ | `sudo eddie-update` legt unter Ubuntu das AppArmor-Profil an; `journalctl -u eddie-keeper -n 50` |
