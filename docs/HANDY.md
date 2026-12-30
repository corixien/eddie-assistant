# Eddie auf dem Handy

Die App ist eine umgebaute Fassung von [Buddy](https://github.com/ghorbelhamdi/buddy-android). Sie läuft ab Android 11
auf arm64-Geräten und kennt drei Wege, oben im Chat als Umschalter. Er wechselt nur den Chat darunter: Kopfzeile,
Umschalter und die Leiste unten bleiben stehen.

- **Eddie** (der erste Bildschirm): der Chat mit deinem Server, seine Anrufe und Rückfragen.
- **Claude Code**: Claude Code direkt auf dem Handy (in einem kleinen Linux in der App, auf Buddys Motor), als
  schlichter Chat: Nachrichten und Schritte, Rückfragen zum Erlauben, Stoppen, Verlauf und neuer Chat. Beim ersten Mal
  führt eine Karte durch Einrichten (etwa 230 MB) und Anmelden. Er weiß nichts von Eddies Gedächtnis. Oben stehen dann
  seine Knöpfe: Chat als neuen an die Claude-App weitergeben, Verlauf (eine eigene Seite über dem Chat) und neuer Chat.
  Buddys übrige Oberfläche ist nicht mehr erreichbar.
- **Fragen**: ein neuer Chat in der Claude-App, er steht dort in deiner Liste. Eddie übergibt nur, was du geschrieben,
  gesprochen oder ausgeschnitten hast; abschicken tust du in der Claude-App. Beim ersten Mal fragt sie „Senden an“:
  Mit „Immer in einen neuen Chat teilen“ fällt die Frage weg. Stand in Claudes Feld noch ein alter Entwurf, entfernt
  ihn Eddies Bedienungshilfe, sodass nur deine neuen Worte dastehen. Ist sie aus, öffnet Eddie den Chat über einen
  Link: Der ersetzt den Entwurf auch, Claude setzt dann aber eine Warnung darüber.

Ein langer Druck auf das App-Symbol bietet Sprechen, Claude Code und Fragen direkt an.

Alles, was die PC-App kann, steht in der Leiste unten: **Chat, Heute, Quellen, Gehirn, Remote** (Remote Control: Bildschirm und
Befehlszeile) und **Mehr** (Einstellungen mit Geräten und Erweiterungen, Protokoll, Dieses Handy, Claude Code).
**Quellen** hat die drei Reiter Übersicht, Browser und CLI & MCP.

## Bauen und installieren

Du brauchst JDK 17 oder neuer, das Android SDK mit NDK und ein Handy mit USB-Debugging.

```bash
git submodule update --init
ANDROID_HOME=~/android-sdk bash install/build-android.sh --install
```

Beim ersten Lauf entsteht in `~/.eddie-signing/` der Signierschlüssel. **Sichere diesen Ordner.** Ohne ihn lässt sich
die installierte App nur noch löschen und neu installieren, nicht mehr aktualisieren.

## Koppeln

1. Am PC in Eddie **Einstellungen → Geräte → Gerät koppeln** öffnen (oder auf dem Server `eddie pair`).
2. Den QR-Code mit der Kamera scannen und **Eddie** wählen, oder Adresse und Code in der App eintippen.
3. **Verbinden** antippen.

Von unterwegs erreicht das Handy den Server nur über eine Adresse, die von außen gilt, siehe
[SERVER.md](SERVER.md) (Tailscale Funnel). Im Heimnetz reicht die Adresse des Rechners, zum Beispiel
`192.168.1.20:4517`; dafür muss der Server im Netz lauschen (PC-App: Einstellungen).

**Zieht der Server um** (anderes Netz, anderer Rechner), bleibt die Kopplung: unter „Dieses Handy“ nur die Adresse
ändern und auf **Verbinden** tippen. Ist am Server eine öffentliche Adresse eingetragen, wechselt das Handy beim
nächsten Verbinden von selbst dorthin.

## Berechtigungen

Wann Eddie und Claude Code vor einem Schritt fragen (nie, nur bei Riskantem, bei allem), stellst du unter
**Mehr → Einstellungen → Allgemein → Rückfragen** ein. Die Zeile für Claude Code gilt nur für dieses Handy. Details und
Grenzen stehen in [SICHERHEIT.md](SICHERHEIT.md).

Die App fragt nichts von selbst. Unter den Einstellungen (Regler oben rechts) steht jede einzeln:

| Berechtigung | Wofür |
| --- | --- |
| Benachrichtigungen | Nachrichten, Rückfragen und Anrufe |
| Anrufe auf dem Sperrbildschirm | der Anruf füllt den Bildschirm |
| Im Hintergrund verbunden bleiben | Android trennt die Verbindung sonst nach einer Weile |
| Mikrofon | Diktieren |
| Über anderen Apps anzeigen | Eddie am Displayrand |
| Zugriff auf Benachrichtigungen | Modi erkennen (freiwillig) |
| Bedienungshilfe | „Ausschnitt“ und dass Eddie das Handy bedient |
| Standort | nur wenn Eddie danach fragt |
| Kalender | Google- und Samsung-Kalender unter „Quellen“ (freiwillig) |

Unter **Dieses Handy → Quellen** schaltest du außerdem „Messenger in Eddie zeigen“ ein. Ab Werk ist es aus. Dann geht
das, was Benachrichtigungen von WhatsApp, Signal, Telegram, Discord und Teams zeigen, an deinen Server, und eine
Antwort aus der App läuft über das Antwortfeld der Benachrichtigung. Alte Verläufe gibt es so nicht.

## Seiten unter „Quellen“

Webseiten und Dayloop laufen am Handy in der App selbst, jede in einer eigenen Ansicht ohne Zugang zur App. Oben links
(oder mit „Zurück“) geht es wieder zur Liste, die Seite bleibt, wie du sie verlassen hast. Die Anmeldungen am Handy sind
getrennt von denen am PC; einmal anmelden reicht.

Dayloop ist hier die Web-App. Widgets und Erinnerungen kommen weiter von der Dayloop-App.

## Eddie am Displayrand

Eddie klebt am Rand und schaut halb daraus hervor.

- **Antippen:** Er kommt heraus, rund um ihn steht der innere Ring: **Eddie, Claude Code, Fragen, Schließen**. Ein
  Tipp auf einen der drei Wege öffnet außen einen zweiten Ring mit **Sprechen, Chat, Ausschnitt**; bei Claude Code
  zusätzlich **Am PC**, eine neue Claude-Code-Sitzung auf deinem Rechner in der Claude-App. Noch einmal auf die Figur
  in der Mitte tippen öffnet direkt Eddies Chat.
- **Herausziehen und kurz still halten:** Die Ringe erscheinen; den Finger über einen Weg nach außen auf eine Aktion
  ziehen und loslassen.
- **Weiter ziehen:** Er reißt als Tropfen ab, hängt unter dem Finger und lässt sich an jeden Rand werfen oder höher
  und tiefer absetzen. Dort saugt er sich wieder an; im Flug kann man ihn auch wieder fangen.
- Fängt eine andere App Wischgesten am Rand ab (zum Beispiel Samsungs „One Hand Operation+“), erst einen Moment auf
  Eddie halten und dann ziehen.
- Solange Eddie selbst offen ist, bleibt der Rand frei.

Form, Farbe und Augen (Einstellungen → Aussehen) gelten auch für die Figur am Rand, die Benachrichtigungen und das
App-Symbol. Das Symbol wechselt, sobald Eddie nicht mehr im Vordergrund ist.

## Anhängen und Ausschnitt

Links neben dem Textfeld sitzt ein **+**: **Bild, Kamera, Video, Audio, Datei, Ausschnitt**. Bilder und Audios lassen
sich mehrfach auswählen und werden nicht zugeschnitten (höchstens 12 Anhänge auf einmal). Gesprochenes in Audio und
Video schreibt Voiceo ab, von Videos gehen zusätzlich vier Standbilder mit. An Eddie geteilte Dateien landen ebenso
als Anhang im Chat.

**Ausschnitt** (im + oder im Rand-Menü) macht ein Bildschirmfoto. Den Rahmen an den Ecken ziehen, etwas dazu schreiben
und **Senden**, oder mit **An den Chat** nur anhängen. Am PC: **+** im Chat, das Menü im Infobereich oder
**Alt+Umschalt+E**.

## Diktieren

Die Aufnahme läuft in der Eddie-App: Balken, Zeit, **✓** zum Beenden, **✕** zum Verwerfen. Ist Voiceo installiert und
kann Aufnahmen abschreiben, kommt der Text von dort (Modell, Nachbearbeitung, Wörterbuch); sonst hört die
Spracherkennung des Handys zu. Der Text steht erst im Feld und wird von dir gesendet. Voiceos eigenes Fenster öffnet
Eddie nie, auch nicht am PC; dort braucht das Diktat ein Voiceo, das Aufnahmen abschreiben kann.

## Anrufe und Modi

Eddie ruft an, wenn etwas dringend ist. Nach dem Annehmen steht seine Nachricht da; verpasste Anrufe stehen über dem
Eingabefeld. Wann er sich zurückhält, bestimmt der Modus des Handys:

| Modus | Eddie |
| --- | --- |
| Schule, Nacht | ruft nicht an, Nachrichten kommen lautlos |
| Zuhause | darf immer, auch nachts |
| keiner | richtet sich nach „Nicht stören“ und den Ruhezeiten |

Damit das von selbst geht, in den Samsung Einstellungen unter **Modi und Routinen → Routinen → +** eine Routine
anlegen: **Wenn** der Modus an ist, **Dann** **App öffnen → Eddie: Schule** (oder Nacht, Zuhause), und unter
**Wenn Routine endet** noch **App öffnen → Eddie: Kein Modus**. Ein Modus selbst hat diese Ende-Aktion nicht, nur eine
Routine.

Auch ohne das Ende merkt Eddie meist, dass ein Modus vorbei ist: wenn „Nicht stören“, das mit ihm anging, wieder
ausgeht oder seine Meldung verschwindet (mit Zugriff auf Benachrichtigungen), spätestens nach 10 Stunden (Schule) oder
12 Stunden. Von Hand gesetzte Modi bleiben, bis du sie änderst. Mit dem Zugriff auf Benachrichtigungen erkennt Eddie
Modi auch an ihrer Meldung.

## Was Eddie am Handy darf

Ansehen (Bildschirm, Akku, Standort) darf er ohne Nachfrage, wenn die Berechtigung erteilt ist. Tippen, Wischen,
Schreiben und Apps öffnen bestätigst du jedes Mal. In Passwortfelder schreibt er nicht. Siehe
[SICHERHEIT.md](SICHERHEIT.md).
