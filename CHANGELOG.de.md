# Änderungen

[English](CHANGELOG.md) · **Deutsch**

Was sich von Version zu Version geändert hat, in Alltagssprache. Die neueste Version steht oben.

**Update:** `cd /root/meshlink-chat && git pull && ./install.sh --update`. Offene Apps laden sich danach von selbst neu.
**Zurück zu einer älteren Version:** `git checkout v1.10.7 && ./install.sh --update` (beliebigen Tag einsetzen).

## Auf einen Blick

| Version | Datum | Das Wichtigste |
|---|---|---|
| [1.13](#1135--2026-12-07) | Dez. 2026 | Karte und Nodes im Detail: Live-Popup mit Text, Paket öffnen, Node-Steckbrief, @-Auswahl |
| [1.12](#1120--2026-12-03) | Dez. 2026 | Kanäle im Netz: öffentliche Hashtag-Kanäle finden und hinzufügen |
| [1.11](#1112--2026-12-03) | Dez. 2026 | Statistik mit Paket-Forensik, fremden Kanälen und Automatiken |
| [1.10](#1107--2026-12-01) | Nov. 2026 | Server-Einstellungen in der App, Kanäle & Scopes, DM-Diagnose, lange Nachrichten teilen |
| [1.9](#190--2026-11-27) | Nov. 2026 | Statistik für alle, Funk-Auslastung, Frag die App |
| [1.8](#181--2026-11-25) | Nov. 2026 | Neue Optik mit eigenen Symbolen |
| [1.5–1.7](#170--2026-11-25) | Nov. 2026 | Leiste unten, Filter, Kontakte mit Weg, App als Module |
| [1.4](#146--2026-11-19) | Nov. 2026 | Repeater-Verwaltung |
| [1.0–1.3](#130--2026-11-15) | Nov. 2026 | Erste Version, zwei Sprachen, Paketverkehr der Repeater |

---

## 1.13.5 – 2026-12-07

- Ein Tipp auf ein Reaktions-Emoji zeigt jetzt, wer reagiert hat (kleines Fenster mit den Namen). Vorher ging das nur mit der Maus (drüberfahren) und am Handy gar nicht. Tippen löst auch nicht mehr versehentlich eine eigene Reaktion aus. Neue Reaktionen setzt man weiter über langes Drücken auf die Nachricht; in MeshCore lassen sich Reaktionen nicht zurücknehmen.

## 1.13.4 – 2026-12-06

- Reaktionen (Emoji), die andere auf deine Nachrichten schicken, werden wieder angezeigt – als kleines Emoji unter der Nachricht, bei deinen eigenen wie bei fremden. MeshMonitor liefert Reaktionen über einen eigenen Weg aus, der nie in der normalen Nachrichtenliste auftaucht; die App hat daraus bisher nichts Anzeigbares gemacht. Gezeigt wird nur das Emoji, nie der rohe Reaktionstext oder eine ID.

## 1.13.3 – 2026-12-05

- Live-Karte, Paket-Fenster und Paketliste zeigen jetzt den Absender von Kanal-Nachrichten (eigene Kanäle). Im Paket-Log von MeshMonitor steht nur der Text; der Absender kommt jetzt über MeshMonitors eigene Funktion „Paket entschlüsseln“. Dabei wird nichts ins Mesh gesendet, die Schlüssel bleiben in MeshMonitor, die Ergebnisse liegen nur im Speicher (höchstens 500).
- Der Weg-Typ „TRANSPORT_FLOOD“ wurde auf der Live-Karte zu „TRANSPORT_FL“ abgeschnitten; jetzt steht dort „Flood mit Scope“.

## 1.13.2 – 2026-12-05

- Karte: Ein angetipptes Live-Paket öffnet jetzt im selben Fenster wie der Node-Steckbrief (am PC rechts, am Handy von unten) statt als Karten-Popup. Die Karte springt beim Öffnen nicht mehr weg, und lange Wege mit vielen Hops lassen sich scrollen statt unten abgeschnitten zu sein.

## 1.13.1 – 2026-12-05

- Direkt nach einem Neustart des Dienstes konnte die App kurz eine leere Node-Liste bekommen, wenn sie genau während des ersten Abgleichs mit MeshMonitor lud. Jetzt wartet sie auf diesen Abgleich.

## 1.13.0 – 2026-12-05

**Neu: Karte und Nodes im Detail** (MeshCore)

- **Live-Karte:** Tippst du eine Paket-Spur an, steht im Fenster jetzt auch, **von wem** das Paket ist, in **welchem Kanal** und der **Text** (bei eigenen Kanälen, die MeshMonitor lesen kann; gekürzt, wenn es eng wird). Fremde Kanäle zeigen den gefundenen Hashtag-Namen oder die Kennung.
- **Paket öffnen** direkt aus dem Live-Fenster: dasselbe Paket-Fenster wie im Analyzer, Byte für Byte, als Blatt über der Karte. Schließen führt zurück zur Karte, die weiterläuft; Zoom und Ausschnitt bleiben.
- **Node-Steckbrief:** Node auf der Karte antippen öffnet ein Fenster über der Karte (PC rechts, Handy von unten: hochziehen = groß, runterwischen = zu). Es zeigt aus den letzten 24 Std. des Paket-Logs: Pakete von ihm, Adverts, wie viel er weitergeleitet hat (und welcher Anteil am Verkehr bei dir), wie du ihn hörst (direkt / als letzter Repeater, mit Ø SNR), Nachbarn im Weg, häufigste Wege und die letzten Pakete zum Antippen. Dazu Entfernung und Richtung von dir.
- **Ganzer Steckbrief** auf der Node-Seite, zusätzlich mit Pakettypen, letzten Adverts, Kennungsbreite im Weg und Uhr-Abweichung des Nodes. „Frag die App“ nennt den Verkehr der letzten 24 Std. ebenfalls.
- Ehrlich gerechnet: Alles nur aus Sicht deines Companions. Teilen sich mehrere Nodes eine 1-Byte-Kennung, zählen solche Treffer als „unsicher“, es wird nie geraten.
- **@-Auswahl im Kanal:** `@` tippen zeigt, wer in diesem Kanal geschrieben hat, die neuesten zuerst. Weitertippen filtert, Antippen oder Enter setzt `@[Name]` ein.
- Verlässt du die Karte mit offenem Fenster, läuft im Hintergrund nichts weiter (keine Abrufe, keine Animationen).

**Verbessert**

- **Lange Nachrichten teilen:** Die Teile sind jetzt gleich lang statt „erster randvoll, Rest im letzten“, und jeder Teil bleibt mindestens 10 Bytes unter der Grenze (notfalls ein Teil mehr, höchstens 4). Volle Pakete sind am längsten in der Luft und gingen öfter verloren, gerade der erste Teil.
- Live-Karte: „ohne Position“ zählt nicht mehr die Pakete mit, die nur übersprungen wurden, weil gerade zu viele gleichzeitig flogen. Die stehen jetzt getrennt als „übersprungen“ da.
- Breite Ansicht: Die Leiste unten erscheint sofort, auch wenn nur die Chatliste offen ist.

**Intern, keine sichtbare Änderung**

- Der Server ist von einer großen Datei in Module nach Thema aufgeteilt (`server/*.js`, `server/routes/`). Geprüft, indem alter und neuer Server dieselben Antworten liefern.

## 1.12.0 – 2026-12-03

**Neu: Kanäle im Netz** (☰ → Netz, MeshCore)

- Zeigt öffentliche Hashtag-Kanäle, die du noch nicht abonniert hast, aus dem Paket-Log der letzten 24 Std.: Nachrichten, letzte Aktivität, Takt, Scope und die letzten 3 Nachrichten als Vorschau.
- **Hinzufügen** legt einen Kanal mit einem Tipp auf deinem Companion an (nach kurzer Rückfrage, mit Anzeige der freien Plätze).
- Der Name eines Kanals wird nie gefunkt. Die App prüft deshalb Namen gegen echte Pakete: häufige Namen, deine Scopes und **Hashtags, die in Nachrichten erwähnt werden** („kommt mal in #ruhrpott“). Ein Treffer ist sicher, weil Prüfcode und Entschlüsselung passen müssen.
- Kanäle ohne bekannten Namen stehen darunter und lassen sich antippen, um Namen zu testen. Echte private Kanäle bleiben unlesbar.
- Alles frisch berechnet und nur im Speicher. Braucht das Recht `packetmonitor:read`, zum Hinzufügen Schreibrecht auf Kanäle.

## 1.11.2 – 2026-12-03

**Gehörte Repeater bei DMs mit Namen**

- Geht eine DM über einen festen Weg, nennt die Sprechblase jetzt den Repeater, den dein Gerät beim Weitergeben gehört hat, mit SNR. Darunter steht der restliche gelernte Weg bis zum Empfänger: „RPT 1 · weiter über RPT 2 › RPT 3 zum Empfänger“.
- Das klappt auch ohne ✓✓. Bisher kannte die App den Weg erst nach der Zustellung und schrieb nur „Erster Repeater im Weg“. Jetzt merkt sich der Server beim Senden, über welchen Weg die DM rausging (nur im Speicher).
- Neu: dieser Changelog.

## 1.11.1 – 2026-12-02

**Statistik leichter lesbar**, auch für Leute, die sich mit MeshCore nicht auskennen.

- **Fremde Kanäle:** Kanäle, die in festem Takt senden (Baken, Bots, Automatiken), stehen immer oben, auch wenn sie selten senden. Darunter die Kanäle mit dem meisten Verkehr.
- **Regelmäßige Sender** in ganzen Sätzen: „#45 fragt 3 Geräte ab · ~alle 30 Min.“ statt Listen von Kennungen. Fragt ein Gerät mehrere andere im gleichen Takt ab, steht es als eine Zeile da.
- **Auf einen Blick** nennt, wie viele fremde Kanäle im Takt senden, und die fleißigste Automatik im Netz.
- **Pakettypen** mit kurzer Erklärung; unbekannte heißen „Unbekannter Typ 12“.

## 1.11.0 – 2026-12-02

**Statistik mit Paket-Forensik (MeshCore)**

- **Warum so viele Pakete?** Zeigt den Weg von „empfangen“ über „einzelne Pakete“ zu „Nachrichten an dich“, mit dem Anteil der Kopien (dasselbe Paket über mehrere Repeater), dem Netz-Verkehr und fremden Kanälen.
- **Fremde Kanäle:** Kanal-Kennung, Scope und Takt. Automatiken fallen auf: fester Abstand, rund um die Uhr, immer gleich große Pakete.
- **Regelmäßige Sender:** Abfragen oder DMs zwischen denselben Geräten in festem Takt.
- **Namen testen:** Ein vermuteter Hashtag-Name wird am Prüfcode echter Pakete geprüft, ein Treffer ist sicher. Private Kanäle mit Zufalls-Schlüssel bleiben unlesbar.
- Abschnitte mit Sprungleiste; Antippen öffnet Details (Verlauf, Tageszeit, erster Repeater, Empfangswege).
- Alles wird bei jedem Öffnen frisch aus dem Paket-Log von MeshMonitor berechnet und nur im Speicher gehalten.

## 1.10.7 – 2026-12-01

**DMs zuverlässiger zustellen (MeshCore)**

- Wurde in den letzten 2 Std. keine DM an einen Kontakt zugestellt, setzt MeshLink den alten Weg vor dem Senden zurück. Die DM geht dann per Flood, der Companion lernt aus dem ACK den frischen Weg, und weitere DMs gehen wieder direkt. Das spart drei Fehlversuche auf einem veralteten Weg.
- **„DMs immer per Flood“** pro Kontakt (Kontakt-Details → Verbindung) für Kontakte mit wechselndem Weg.
- Eine `[dm]`-Zeile im Protokoll zeigt, wenn per Flood gesendet wird.

## 1.10.6 – 2026-12-01

**Geteilte Nachrichten warten aufeinander**

- DM: Der nächste Teil geht erst raus, wenn der vorige zugestellt ist (✓✓). Klappt das nicht, stoppt die App und der Rest steht wieder im Eingabefeld.
- Kanal: Der nächste Teil wartet auf das erste Echo eines Repeaters.
- „Nochmal senden“ berücksichtigt auch die automatischen Wiederholungen von MeshMonitor.
- Repeater-Verwaltung: „No status received“ gilt als fehlende Antwort, nicht als Fehler.

## 1.10.5 – 2026-11-30

**Lange Nachrichten teilen** (☰ → Einstellungen, je Gerät, ab Werk aus)

- Zu lange Nachrichten werden in bis zu 4 Teile mit Nummer `(1/2)` geteilt. Getrennt wird bevorzugt am Satzende, nie mitten in Umlauten, Emoji oder Erwähnungen.
- Der Zähler zeigt vorher, wie viele Teile es werden. Jeder Teil kostet Airtime, darum höchstens 4.

## 1.10.4 – 2026-11-30

**Senden ohne Fehlalarm**

- Antwortet MeshMonitor langsam, weil der Companion beschäftigt ist, meldet die App keinen Fehler mehr. Sie wartet und prüft, ob die Nachricht trotzdem angekommen ist.
- „Nochmal senden“ zeigt die Wartezeit von MeshMonitor als Countdown.
- Kann MeshMonitor die Kanal-Nachrichten nicht liefern, nimmt MeshLink für 6 Std. einen anderen Weg. Erwähnungen funktionieren dadurch wieder.

## 1.10.3 – 2026-11-29

- Ältere eigene Kanalnachrichten erscheinen nicht mehr bei jedem Abruf als „neu“ im Protokoll.

## 1.10.2 – 2026-11-29

- **Fix:** Bei eigenen Kanalnachrichten fehlten seit 1.10.0 die gehörten Repeater.
- **Neu:** ☰ → Werkzeuge → **Protokoll**: die letzten 600 Zeilen der Server-Konsole, Schlüssel und Passwörter geschwärzt.

## 1.10.1 – 2026-11-29

- „Frag die App“ verwechselt Fragen nicht mehr mit Knotennamen (ein Knoten namens „Repeater“ kaperte jede Frage nach Repeatern).

## 1.10.0 – 2026-11-29

**Server-Einstellungen, Kanäle & Scopes, DM-Diagnose, Härtung**

- **Server-Einstellungen in der App** statt `nano`: Abfrage-Intervall, Verlauf, Anmeldedauer, Quelle, App-Passwort und vieles mehr. Token und Adresse bleiben absichtlich bei der Konsole.
- **Kanäle & Scopes** auf dem Companion anlegen, umbenennen und löschen. Löschen geht nur nach Eintippen des Namens.
- **„Warum?“** an DMs ohne Bestätigung: prüft Empfänger, Weg und gehörte Kopien und schlägt den nächsten Schritt vor.
- **Repeater-Wächter** meldet auch hohe Sendezeit und steigendes Rauschen.
- Kanal-Echos kommen direkt von MeshMonitor.
- **Härtung** u. a. gegen ein kaputtes Sprach-Cookie; dazu automatische Tests.

## 1.9.0 – 2026-11-27

**Statistik für alle, Funk-Auslastung, richtige Repeater bei DMs, Frag die App**

- **Statistik auf einen Blick:** Zusammenfassung in ganzen Sätzen, Karte „Deine Nachrichten“ und an jeder Karte eine Erklärung über **?**.
- **Funk-Auslastung:** wie viel Prozent der Zeit Funk in der Luft war, dazu die Sendezeit deiner Favoriten-Repeater gegen die 10-%-Grenze.
- **Neu im Netz:** Knoten, die zum ersten Mal gehört wurden.
- **Richtige Repeater bei eigenen DMs:** Auf einem festen Weg nennt die gehörte Kopie nur den Rest des Wegs. MeshLink sucht die Kopien im Paket-Log und zeigt, wer wirklich gesendet hat.
- **Frag die App:** Fragen in deinen Worten, z. B. „Wer hat sich umbenannt?“ oder „Wie voll ist der Funk?“. Keine KI, nichts geht nach außen.

## 1.8.1 – 2026-11-25

- **Fix:** Das Statistik-PDF am PC zeigte nur „Zähle Nachrichten …“.

## 1.8.0 – 2026-11-25

**Neue Optik**

- Helle Kopfleiste, Grün nur noch als Akzent, eigene Linien-Symbole statt Emojis, Schrift Inter mitgeliefert.
- Neue Node-Seite mit festen Aktionen (Nachricht · Karte · Favorit · Ping · Verwaltung).
- Schalter **System · Hell · Dunkel**, Wischen nach rechts zum Antworten, dezente Bewegung.

## 1.7.0 – 2026-11-25

- Interner Umbau ohne sichtbare Änderung: Die App besteht jetzt aus Modulen statt einer großen Datei. Weiter ohne Build-Schritt und ohne Abhängigkeiten.

## 1.6.0 – 2026-11-25

- **Kontakte** zeigen Art, gespeicherten Weg und Schlüsselanfang; ⋮ öffnet ein Menü.
- Kanäle mit eigenem Scope tragen ein 🔒-Schild. Die Repeater-Anmeldung zeigt den Weg zum Repeater.

## 1.5.0 – 2026-11-25

- **Leiste unten:** Chats · Kontakte · Karte · Repeater · Mehr.
- **Chatliste** mit Suchzeile und Filtern: Alles · Ungelesen · ★ · DMs · Kanäle.

## 1.4.6 – 2026-11-19

- In einem vollen Mesh kam das ACK einer DM nicht in der App an, obwohl MeshMonitor sie als zugestellt zeigte. Behoben.

## 1.4.5 – 2026-11-17

- Die MeshMonitor-Version wird wieder erkannt, damit gelten wieder die vollen Nachrichtenlängen.

## 1.4.4 – 2026-11-17

- Feste Kanalfarben je Art (Hashtag, privat, Public), besser sichtbare Schalter im Dunkelmodus.

## 1.4.3 – 2026-11-16

- Das Gastpasswort lässt sich über MeshMonitor nicht leeren; die App sagt das jetzt, statt „gelöscht“ zu melden.

## 1.4.2 – 2026-11-16

- Fehlerbehebungen aus einer Code-Durchsicht. Unter anderem erscheint jemand mit deinem Namen nicht mehr als „du“, und jede Quelle hat ihren eigenen Gelesen-Stand.

## 1.4.1 – 2026-11-15

- Die Eingabezeile rutscht am Handy nach dem Neuladen nicht mehr aus dem Bild.

## 1.4.0 – 2026-11-15

**Repeater-Verwaltung** (ab Werk aus, `REMOTE_ADMIN=1`)

- Status, Konsole und Einstellungen eines Repeaters über MeshMonitor. Gefährliche Befehle laufen erst nach Eintippen des Namens.
- Nachbarn seitenweise laden und auf der Karte zeigen.

## 1.3.0 – 2026-11-15

- Kanäle sortieren (wie im Gerät, neueste, meiste, A–Z). Kanal-Symbol nach Art: # Hashtag, Schloss privat, Globus Public.

## 1.2.1 – 2026-11-15

- Repeater-Echos werden über den Fingerabdruck des Pakets zugeordnet; Echos nach einem Resend zählen jetzt mit.

## 1.2.0 – 2026-11-14

- **Paketverkehr deiner Repeater** pro Stunde und Tag, aus ihren eigenen Zählern. Nichts wird geschätzt.

## 1.1.0 – 2026-11-14

- Die ganze App auf **Deutsch und Englisch**, umschaltbar pro Gerät. Weitere Sprachen über `public/i18n/<code>.json`.

## 1.0.0 – 2026-11-14

**Die erste Version**

- Chat mit Kanälen, DMs, Antworten, Reaktionen und Erwähnungen; Repeater-Echos unter jeder eigenen Nachricht.
- Karte mit Live-Paketen, Paket-Analyzer, Werkzeuge (Traceroute, Ping, Pfad zurücksetzen), Statistik als PDF, Push.
- Spricht nur mit der MeshMonitor-API, speichert nichts außer Push-Abos, ohne npm-Abhängigkeiten.
