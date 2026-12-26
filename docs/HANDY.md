# Eddie auf dem Handy

Die App ist eine umgebaute Fassung von [Buddy](https://github.com/ghorbelhamdi/buddy-android). Sie läuft ab Android 11
auf arm64-Geräten und hat zwei Seiten:

- **Eddie** (der erste Bildschirm): der Chat mit deinem Server, seine Anrufe und Rückfragen.
- **Lokal Claude**: der Agent direkt auf dem Handy, mit allem, was Buddy kann. Er weiß nichts von Eddies Gedächtnis.

Alles, was die PC-App kann, steht in der Leiste unten: **Chat, Heute, Gehirn, Remote** (Remote Control: Bildschirm und
Befehlszeile) und **Mehr** (Browser, Quellen, Einstellungen mit Geräten und Erweiterungen, Protokoll, Dieses Handy,
Lokal Claude).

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

## Berechtigungen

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

## Eddie am Displayrand

Eddie schaut halb aus dem Rand hervor.

- **Antippen:** Er kommt heraus und seine Aktionen verteilen sich rund um ihn: **Sprechen, Chat, Ausschnitt, Lokal
  Claude, Schließen**. Noch einmal auf Eddie tippen öffnet den Chat.
- **Herausziehen und kurz still halten:** Die Aktionen erscheinen; den Finger auf eine ziehen und loslassen.
- **Weiter ziehen:** Er hängt unter dem Finger und lässt sich an jeden Rand werfen oder höher und tiefer absetzen.
- Fängt eine andere App Wischgesten am Rand ab (zum Beispiel Samsungs „One Hand Operation+“), erst einen Moment auf
  Eddie halten und dann ziehen.
- Solange Eddie selbst offen ist, bleibt der Rand frei.

Form, Farbe und Augen (Einstellungen → Aussehen) gelten auch für die Figur am Rand, die Benachrichtigungen und das
App-Symbol. Das Symbol wechselt, sobald Eddie nicht mehr im Vordergrund ist.

## Ausschnitt an den Chat

**Ausschnitt** im Rand-Menü macht ein Bildschirmfoto. Den Rahmen an den Ecken ziehen, etwas dazu schreiben und
**Senden**, oder mit **An den Chat** nur anhängen. Genauso geht es mit Bildern, die du an Eddie teilst oder im Chat
über das Bild-Symbol anhängst. Am PC: Bild-Symbol im Chat, das Menü im Infobereich oder **Alt+Umschalt+E**.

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

Damit das von selbst geht, in den Samsung **Modi und Routinen** beim jeweiligen Modus die Aktion **App öffnen** wählen
und dort **Eddie: Schule**, **Eddie: Nacht** oder **Eddie: Zuhause**; beim Beenden **Eddie: Kein Modus**. Mit dem
Zugriff auf Benachrichtigungen erkennt Eddie Modi auch an ihrer Meldung. Von Hand geht es in den Einstellungen der App.

## Was Eddie am Handy darf

Ansehen (Bildschirm, Akku, Standort) darf er ohne Nachfrage, wenn die Berechtigung erteilt ist. Tippen, Wischen,
Schreiben und Apps öffnen bestätigst du jedes Mal. In Passwortfelder schreibt er nicht. Siehe
[SICHERHEIT.md](SICHERHEIT.md).
