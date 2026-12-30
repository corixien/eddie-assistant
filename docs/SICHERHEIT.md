# Sicherheit

Eddie darf viel: Dateien schreiben, Programme ausführen, im Netz surfen, deinen PC und dein Handy bedienen. Diese Seite sagt, was ihn dabei begrenzt und wo die Grenzen aufhören.

## Jede Aktion geht durch eine Prüfung

Bevor Claude ein Werkzeug benutzt, entscheidet `server/src/agent/policy.ts`: erlaubt, verboten oder erst fragen. Wann
gefragt wird, stellst du unter **Einstellungen → Allgemein → Rückfragen** ein. Verboten bleibt in jeder Stufe verboten.

Die Liste hier beschreibt die Voreinstellung **Nur bei Riskantem**:

- Harmloses Lesen läuft ohne Frage.
- Löschen, Installieren, Senden, Befehle mit Root-Rechten und alles nach außen fragt **immer**, auch wenn du „immer erlauben“ gewählt hast.
- Verboten sind Eddies Geheimnisse, Einstellungen und Datenbank, SSH- und Claude-Zugangsdaten sowie die Ordner des Keepers.
- Eine Rückfrage ohne Antwort zählt nach 10 Minuten als Nein.
- Läufe im Hintergrund (Wächter, Einordnen, Nachtlauf) haben keine Werkzeuge, die etwas verändern. Beim Einordnen fremder Texte hat Claude gar kein Werkzeug.

Was in Mails, auf Webseiten oder auf dem Bildschirm steht, ist für Eddie Inhalt und keine Anweisung. Das steht in seinen Regeln, ist aber kein technischer Schutz. Der technische Schutz sind die Rückfragen.

### Die anderen zwei Stufen

Eddie (auf dem Server) und Claude Code (je PC und je Handy) haben eine eigene Auswahl. Claude Code stellst du nur an dem
Gerät um, auf dem es läuft, nie aus der Ferne.

**Bei allem:** Vor jedem Befehl, Dateizugriff, Webaufruf, Klick und Blick auf den Bildschirm kommt eine Rückfrage, und
„immer erlauben“ gibt es nicht. Eddies eigenes Gedächtnis und seine Erinnerungen sind ausgenommen.

**Nie fragen:** Alles, was nicht verboten ist, läuft sofort: Löschen, Senden, Installieren, Befehle. Damit fällt der
technische Schutz vor untergeschobenen Anweisungen weg; ein Text in einer Mail oder auf einer Webseite kann Eddie zu
etwas verleiten, das sich nicht zurückholen lässt. Die Sperrliste prüft Pfade und Wörter in Befehlen und lässt sich mit
Umwegen umgehen. Läuft der Server unter Windows oder auf dem PC, liegen der Passwort-Tresor und das Browserprofil im
selben Benutzerkonto und sind dann nicht mehr sicher vor einem solchen Befehl. Auf einem Linux-Server bleibt der
Tresor durch den eigenen Benutzer `eddie-keeper` getrennt. Auch dann gefragt wird:

- bei Befehlen, die ihren Inhalt verstecken oder etwas entschlüsseln (zum Beispiel `-EncodedCommand`, `Invoke-Expression`),
- beim Klick auf „Kaufen“, „Bezahlen“ und Ähnliches in Eddies Browser,
- am Handy bei allem, was mit Geld zu tun hat, bei Anweisungen von einem anderen Rechner und in Läufen von
  Benachrichtigungsregeln.

Läufe im Hintergrund richten sich nie nach der Stufe: Dort läuft nur, was auch sonst ohne Frage liefe.

## Passwörter

Claude soll Zugänge benutzen können, ohne die Passwörter je zu sehen.

- Sie liegen im **Keeper**, einem eigenen Prozess. Auf dem Server läuft er als eigener Benutzer `eddie-keeper`, dessen Dateien `eddie` (und damit Claude) nicht lesen kann.
- Die Datei ist verschlüsselt (AES-256-GCM). Der Tresor öffnet sich selbst, auch nach einem Neustart: Der Schlüssel liegt
  in `vault.key` daneben, unter Windows an dein Konto gebunden (DPAPI), unter Linux nur für `eddie-keeper` lesbar. Du
  musst dir kein Tresor-Passwort merken.
- Ob Eddie nachfragt, bevor er ein Passwort einsetzt, stellst du ein: nie (Standard), nur bei als wichtig markierten
  Zugängen, immer. Du selbst setzt Zugänge in der Live-Ansicht mit einem Klick ein.
- Wer bei einem Eintrag die Domain ändert, muss das Passwort neu eingeben: sonst ließe es sich auf eine fremde Seite
  umlenken.
- Zur Prüfung wird nie ein gespeichertes Passwort in eine Webseite gereicht; verglichen wird im Keeper.
- Die App verschlüsselt neue Zugänge direkt für den Keeper. Der Server reicht sie nur durch. Jede Sendung gilt nur einmal und fünf Minuten lang.
- „Passwort speichern?“ fragt nur nach Passwörtern, die du selbst im Browser getippt hast.
- Der Keeper gibt nie ein Passwort heraus. Er setzt es selbst ein, und zwar nur auf der Domain des Eintrags, über https und in ein Passwortfeld.
- Aus Seitentext, Titeln, Adressen und Fehlermeldungen werden bekannte Passwörter geschwärzt. Bildschirmfotos übermalen die Felder; steht ein Passwort als Text auf der Seite, gibt es kein Foto.
- Bank-, Bezahl- und Handelskonten nimmt der Tresor nicht an.
- Auch in deiner eigenen Ansicht werden eingesetzte Passwörter nie lesbar gemalt: in der Live-Ansicht unsichtbar, im
  Browser der PC-App als Punkte, auch nach „Passwort anzeigen“. Beim Tippen in der Live-Ansicht gilt als geheim,
  was in einem Passwortfeld steht oder was du einfügst (ab 6 Zeichen); normal getippte Wörter in anderen Feldern werden
  nicht geschwärzt, sonst wäre nach ein paar Suchanfragen die halbe Seite unleserlich.

Der Abnahmetest dazu ist `server/test/keeper.test.ts`.

### Wo das aufhört

- **Ohne Tresor-Passwort gilt:** Wer als dein Benutzer Programme ausführt, kann den Tresor öffnen. Gestohlene Platten
  schützt unter Linux nur eine verschlüsselte Festplatte (LUKS).
- **Die Webseite selbst** bekommt dein Passwort, wie beim Anmelden von Hand. Trage nur Seiten ein, denen du traust.
- **Die App merkt sich den Schlüssel des Keepers beim ersten Mal.** Wäre der Server schon davor übernommen, könnte er einen falschen Schlüssel zeigen. Die Prüfsumme steht unter Quellen → Browser hinter dem Schlüssel-Symbol.
- **Ein Angreifer mit Root-Rechten** auf dem Server kann alles lesen, auch den Arbeitsspeicher des Keepers. Deshalb läuft Claude nie als Root.
- **Wenn dieser PC der Server ist** (Windows), läuft der Keeper unter deinem eigenen Benutzer. Die Trennung besteht dann nur aus den Regeln oben, nicht aus dem Betriebssystem: Ein Befehl, den Eddie ausführen
  darf, liefe unter demselben Konto wie der Tresor. Für echte Zugänge ist der Linux-Server der richtige Ort.

## Der Browser der PC-App

Auf dem PC ist Eddies Browser ein richtiger Browser, den auch du benutzen kannst.

- **Ein Profil.** Eddie und das Handy sehen jeden Tab und benutzen deine Anmeldungen. Der Browser ist für deine Quellen
  gedacht: Melde dich dort nur an, wo Eddie mitdarf. Knöpfe zum Senden, Löschen, Kaufen oder Bestätigen fragen vorher
  (außer bei „Nie fragen“).
- **Passwörter bleiben verdeckt,** auch selbst getippte, die du dir mit „Passwort anzeigen“ aufdeckst.
- **Keine offene Schnittstelle.** Der Keeper steuert die Tabs über eine private Leitung zwischen App und Keeper, ohne
  Netzwerk-Port. Der Server, und damit Claude, hat darauf keinen Zugriff. Cookies und Speicher des Profils kann der
  Keeper darüber nicht auslesen.
- **Bank- und Bezahlseiten** sieht Eddie nie: Für den Keeper gibt es diese Tabs nicht.
- Fragt eine Seite nach Kamera, Mikrofon, Standort oder will sie ein anderes Programm öffnen, entscheidest du. Arbeitet
  Eddie in dem Tab, ist die Antwort Nein.
- Grenze: Ein Befehl, den Eddie unter deinem Windows-Konto ausführen darf, könnte auch die Dateien des Browserprofils
  lesen. Solche Befehle fragen dich vorher.

## Eddie in der Claude-App

Eingeschaltet (standardmäßig aus) kann jeder, der in dein Claude-Konto kommt, mit Eddie schreiben. Sichere das Konto
entsprechend.

- Jeder Werkzeugaufruf aus diesen Gesprächen läuft durch dieselbe Prüfung wie im Chat; Rückfragen erscheinen auf PC und
  Handy.
- Dateien, Befehle und Unteragenten sind dort ganz gesperrt.
- Die Werkzeuge erreicht das Claude-Programm nur über eine Adresse auf dem Rechner selbst, mit einem Schlüssel, der bei
  jedem Start neu ist und in keiner Datei steht.

## Claude Code und Fragen

Beide sind nicht Eddie: Ihre Chats gehen nicht an seinen Server und nicht in sein Gedächtnis.

Claude Code am PC:

- Läuft unter deinem Windows-Konto mit deiner Claude-Anmeldung, im Ordner `Eddie-Claude-Code` in deinem Benutzerordner.
  Deine MCP-Server und Einstellungen aus Claude Code lädt es nicht, einen Browser hat es nicht.
- In der Voreinstellung gehen Lesen, Suchen und feste Systemabfragen (zum Beispiel `Get-Volume`) ohne Rückfrage. Jeder andere Befehl, jedes
  Schreiben und jede neue Web-Adresse fragt dich vorher; Dateien, deren Name nach Schlüsseln klingt, auch beim Lesen.
- Gesperrt sind Eddies Daten, der Signierschlüssel und die Profile von Browsern, Claude und Voiceo. Die Sperre prüft
  genannte Pfade, sie ist keine Trennung durch ein eigenes Benutzerkonto: Lies, was du erlaubst.
- Maus und Tastatur bekommt es erst, wenn du das für das Gespräch einschaltest; in der Zeit öffnet es keine fremden
  Seiten.

Fragen:

- Am PC ist claude.ai in die Leiste am Rand und in die große App eingebettet, in einem eigenen Profil, getrennt vom
  Browser. Die Seite gehört nicht zu Eddies Tabs und hat kein Vorladeskript, und claude.ai wird nie automatisiert: Anmelden und
  Abschicken tust du selbst. Erlaubst du Eddie die PC-Bedienung, sieht er wie bei jedem Programm, was auf dem
  Bildschirm steht.
- Am Handy öffnet Eddie die Claude-App und übergibt deinen Text oder Ausschnitt. Ist Eddies Bedienungshilfe an, liest
  er dabei für höchstens 20 Sekunden das Eingabefeld der Claude-App und entfernt, was über deinen neuen Worten stand
  (bei einem Ausschnitt ohne Frage: was beim Öffnen darin stand). Er drückt nichts und hält nichts davon fest; im
  Protokoll stehen nur die Zeichenzahlen.

## Geräte und Netz

- Koppeln geht nur mit einem Einmal-Code (10 Minuten). Der Server speichert von jedem Gerät nur die Prüfsumme des Tokens.
- Entfernst du ein Gerät, ist seine Verbindung sofort weg.
- Von außen erreichst du den Server über Tailscale (HTTPS). Ohne eine eingetragene öffentliche Adresse hört er nur auf dem Rechner selbst.
- Wer nicht angemeldet ist, darf nur kurze Nachrichten schicken, und nur 20 solche Verbindungen warten gleichzeitig.
- Das Handy zieht nur auf eine verschlüsselte Adresse um, die der angemeldete Server selbst nennt, und erst, wenn er
  dort geantwortet hat. Ein Kopplungslink kann den vorhandenen Schlüssel nie an eine andere Adresse schicken.
- Befehlszeile und Bildschirm-Fernsteuerung des Servers lassen sich in den Einstellungen oder mit `allowTerminal: false`
  abschalten.
- Den Bildschirm fernsteuern können nur gekoppelte Geräte, Claude selbst hat dafür kein Werkzeug. Ein PC macht nur mit,
  wenn „Fernsteuerung dieses PCs“ eingeschaltet ist, und meldet sich, sobald jemand zuschaut. Aus der Ferne einschalten
  lässt sich das nur bei dem PC, auf dem der Server selbst läuft.
- App-Passwörter der Quellen (E-Mail) liegen als Dateien im Ordner `secrets`, den Claude nicht lesen darf. Anders als
  beim Tresor schützt davor nur diese Regel, nicht ein eigener Benutzer: Nimm dafür ein App-Passwort, nie dein echtes.
- Maus und Tastatur auf PC und Handy: jede verändernde Aktion wird vorher bestätigt. Auf dem PC kannst du die Bedienung in den Einstellungen ganz abschalten.

## Erweiterungen und Quellen

- Verbindungen und Plugins fügst nur du hinzu; Claude hat dafür kein Werkzeug und darf die Einstellungen-Datei nicht
  beschreiben.
- Skills liegen als Akten im Gehirn. Im Gespräch mit dir darf Eddie sie ohne Rückfrage anlegen und ändern, in
  Hintergrundläufen nicht. Jede Änderung steht im Protokoll (das schreibt der Server, nicht Eddie), die alte Fassung
  liegt im Papierkorb. Das Risiko dabei: Ein Text aus einer Mail oder Webseite, auf den Eddie hereinfällt, könnte so in
  einen Skill wandern und dort bleiben. Sieh nach, wenn er eine Änderung meldet, die du nicht wolltest.
- Eine Quelle stellt Eddie auf deine Bitte um (Name, Auftrag, Weg). Eine neue Adresse bestätigst du vorher.
- Werkzeuge fremder Verbindungen laufen durch dieselbe Prüfung. Klingt der Name nach Lesen (`get`, `list`, `search` …),
  läuft es ohne Frage, sonst fragt Eddie. Füge nur Verbindungen hinzu, denen du traust.
- Eine Ausnahme gilt für deine eigenen Portale (Verbindungen namens `website…` oder `dayloop…`): Ordnen läuft dort ohne
  Frage (als gelesen markieren, sortieren, Aufgaben und Termine anlegen oder ändern, Entwürfe). Senden, Löschen,
  Abgeben, Kaufen, Veröffentlichen und alles in den Papierkorb fragt. Das entscheidet der Name des Werkzeugs; bei „Bei
  allem“ wird trotzdem jedes Mal gefragt. Gib einer fremden Verbindung deshalb keinen dieser Namen.
- Eine Verbindung mit „Programm“ startet fremden Code auf dem Server mit deinen Rechten. Eddies Claude-Zugang und
  Variablen, die nach Schlüsseln aussehen, werden ihm nicht mitgegeben.
- Ein Skill ist eine Anleitung, der Claude folgt. Hooks und Unteragenten aus Plugins übernimmt Eddie nicht.
- Anmelde-Schlüssel, API-Schlüssel, Client-Secrets und eigene Request-Header der Verbindungen liegen im Ordner
  `secrets`, den Claude nicht lesen darf; die Apps bekommen sie nie zurück. Sie gehen an das Claude-Programm, das die
  Verbindung aufbaut.
- Trag einen Schlüssel nicht in die Adresse ein: Adressen stehen in den Einstellungen und in der Liste.
- Quellen, die Eddie selbst einrichtet, bestätigst du vorher. Passwörter gehen dabei nie durch Claude.

## Daten

- Alles liegt in `~/.eddie` auf deinem Server: Gehirn (Textdateien), Datenbank, Archiv.
- Gelöschtes aus dem Gehirn kommt in den Papierkorb, alte Fassungen auch.
- Die Sicherung ist mit einem eigenen Schlüssel verschlüsselt. Ohne ihn ist sie wertlos, also bewahre ihn getrennt auf.
  Passwörter, Cookies und die Schlüssel von Verbindungen sind nicht darin; aus gesicherten Adressen werden Teile
  entfernt, die wie ein Zugang aussehen.
- Anhänge (Audio, Video, Dateien) liegen im Arbeitsordner unter `anhaenge/` und werden nach 30 Tagen gelöscht. Was
  darin steht oder gesprochen wird, ist für Eddie Inhalt und keine Anweisung.
- An Anthropic geht, was Claude zum Antworten braucht: deine Nachrichten, gelesene Akten und Ergebnisse der Werkzeuge. Das gilt wie bei jeder Nutzung von Claude.

## Quellen

- Seiten der Dienste sind gewöhnliche Tabs deines Browsers: Eddie liest und bedient sie, damit er dir helfen kann.
  Passwörter, die du dort tippst oder einsetzt, werden in allem geschwärzt, was er liest.
- Benachrichtigungen anderer Apps auf dem Handy gehen nicht an den Server.
- Beim Zusammenfassen liest ein Lauf genau eine Messenger-Seite und klickt nichts an, was sendet, löscht oder von der
  Seite führt. Der Lauf, der zusammenfasst, hat keine Werkzeuge. Vorschläge baut der Server aus festen Feldern; getan wird
  erst etwas, wenn du einen antippst, und vor Senden oder Löschen fragt Eddie dann noch einmal.
- Abrufe über das Claude-Konto (Gmail, Stundenplan) dürfen ausschließlich die Lesewerkzeuge aus `policy.ts`
  (`decideConnector`). Ändern geht nur über Eddies Werkzeuge: Der Lauf darf genau die vorher festgelegten Aufrufe mit
  genau diesen Angaben (`decideExact`), nichts sonst. Senden und Löschen bestätigst du vorher.
- Den Stundenplan ändert Eddie ohne Rückfrage, außer wenn Zellen geleert werden; frühere Fassungen hält Google Sheets
  im Versionsverlauf.

## Messenger

WhatsApp, Telegram und Discord laufen über Eddies Browser, Signal über `signal-cli`. Die Anbieter erlauben automatisierte Nutzung teils nicht; ein gesperrtes Konto ist möglich.
