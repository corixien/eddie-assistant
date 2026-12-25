# Eddie auf dem Handy

Die App ist eine umgebaute Fassung von [Buddy](https://github.com/ghorbelhamdi/buddy-android). Sie läuft ab Android 11
auf arm64-Geräten und hat zwei Seiten:

- **Eddie** (der erste Bildschirm): der Chat mit deinem Server, seine Anrufe und Rückfragen.
- **Lokal Claude**: der Agent direkt auf dem Handy, mit allem, was Buddy kann. Er weiß nichts von Eddies Gedächtnis.

## Bauen und installieren

Du brauchst JDK 17 oder neuer, das Android SDK mit NDK und ein Handy mit USB-Debugging.

```bash
git submodule update --init
ANDROID_HOME=~/android-sdk bash install/build-android.sh --install
```

Beim ersten Lauf entsteht in `~/.eddie-signing/` der Signierschlüssel. **Sichere diesen Ordner.** Ohne ihn lässt sich
die installierte App nur noch löschen und neu installieren, nicht mehr aktualisieren.

## Koppeln

1. Am PC in Eddie **Server → Gerät koppeln** öffnen (oder auf dem Server `eddie pair`).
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
| Mikrofon | Diktieren ohne Voiceo |
| Über anderen Apps anzeigen | die Kante zum Herausziehen |
| Bedienungshilfe | „Schau hier“ und dass Eddie das Handy bedient |
| Standort | nur wenn Eddie danach fragt |

## Kante am Displayrand

Ein schmaler Streifen am Rand. Nach innen ziehen oder antippen: **Sprechen, Chat, Lokal Claude, Schau hier,
Schließen**. Nach oben oder unten ziehen verschiebt ihn, quer über den Bildschirm wechselt er die Seite.

## Anrufe

Eddie ruft an, wenn etwas dringend ist, nie nachts, in der Schule (Schalter „Schulmodus“) oder bei „Nicht stören“.
Nach dem Annehmen steht seine Nachricht da. Antworten geht per Sprache (mit Voiceo, wenn installiert) oder Tastatur;
das Diktat wird erst gezeigt und von dir gesendet. Verpasste Anrufe stehen über dem Eingabefeld.

## Was Eddie am Handy darf

Ansehen (Bildschirm, Akku, Standort) darf er ohne Nachfrage, wenn die Berechtigung erteilt ist. Tippen, Wischen,
Schreiben und Apps öffnen bestätigst du jedes Mal. In Passwortfelder schreibt er nicht. Siehe
[SICHERHEIT.md](SICHERHEIT.md).
