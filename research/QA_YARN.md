# Getrennte lokale Installationen in Yarn Berry

## Beobachtung am 28.12.2026 (UTC)

Drei Workspaces verwendeten gleich geschriebene Verweise auf jeweils
eigene Verzeichnisse. Im ersten Versuch mit Yarn 4.5.0 lieferte die
Einzelauswahl aller drei Workspaces für `file:./copied` die Version
3.0.0 und für `portal:./vendor` den Platzhalter `0.0.0-use.local`. Die
Sollversionen waren je nach Workspace 1.0.0, 2.0.0 und 3.0.0. In einem
verkleinerten Gegenbeispiel änderte allein die umgekehrte Reihenfolge
der Lockfile-Einträge die ausgewählte Kopie von 3.0.0 auf 1.0.0.

Die erste Indizierung nach Paketname und Anforderung verlor den
Anforderer. Außerdem fasste die zweite Indizierung nach Name und Version
verschiedene Kopien selbst dann zusammen, wenn sie unterschiedliche
Unterabhängigkeiten besaßen. Bei einer verschachtelten Kopie kommt ein
weiterer Fehler hinzu. Der Elternverweis enthält seinerseits einen
kodierten Elternverweis. Eine vollständige Dekodierung bis zum Klartext
verhindert die Zuordnung zum gespeicherten Locator.

Der geänderte Resolver sucht mit dem vollständigen Anforderer und
dekodiert genau eine Ebene. Lokale Installationen erhalten getrennte
Schlüssel. Bei einem [Portal](https://yarnpkg.com/protocol/portal)
stammt die Identität aus dem im Projekt liegenden Manifest. Ein
[Verzeichnislink](https://yarnpkg.com/protocol/link) belegt für sich
keine Paketversion. Eine [Verzeichniskopie](https://yarnpkg.com/protocol/file)
kann zwischen Installation und Auswertung von ihrer Quelle abweichen.

## Kontrollaufbau

Das [Versuchsprogramm](lab/yarn-locators.mjs) erzeugt vier Projekte in
getrennten temporären Verzeichnissen. Yarn 4.5.0 installiert ausschließlich
die lokal erzeugten Pakete. Netzwerk, Telemetrie und Installationsskripte
sind für die Installation abgeschaltet. Verwendet werden `node-modules`,
zwei Werte von [nmHoistingLimits](https://yarnpkg.com/configuration/yarnrc#nmHoistingLimits)
und je ein Lauf mit und ohne abweichende Installationsnamen. Unter jeder
der drei Anwendungen liegen ein Portal, eine Kopie und je eine gleichartig
verschachtelte Abhängigkeit. Aus zwölf Paketen entstehen zwölf verschiedene
Paarungen von Name und Version. Die drei Anwendungs-Workspaces selbst
zählen nicht mit.

Bei jeweils gleicher Benennung entstanden identische Lockfiles für die
beiden Platzierungsvarianten, aber verschiedene Zustandsdateien in
`node_modules`. Die dokumentierte Zuordnung prüft im erzeugten Format 1
den vollständigen Locator samt Kopierhash, alle Installationsorte sowie
Name und Version in den Quell- und Installationsmanifesten. Mehrere
Installationen derselben Kopie müssen identische Manifestbytes aufweisen.
Ein Zustand allein genügt nicht zum Nachweis einer Auslieferung.

Vite, Rollup, esbuild und Webpack erzeugen je vier Varianten pro Projekt.
Insgesamt ergeben sich 64 Builds. Eine Variante ist unminifiziert, eine
minifiziert, eine bindet nur die mittlere Anwendung ein und eine verzichtet
auf Maps. Nur die letzte Variante hat keine Source Maps. Jede Bibliothek
liefert einen eigenen Textwert an ein ausgegebenes Array. Die Sollmenge
entsteht durch Suche nach diesen Werten ausschließlich in den erzeugten
JavaScript-Dateien. Der Lauf bricht bei einer Abweichung von der vorab
gewählten Anwendungsauswahl ab. Die Testanwendung wird nicht ausgeführt.

Der Vergleich verwendet die CLI aus dem npm-Archiv von 1.1.0 und den
lokalen Stand an denselben Dateien. Bei jeder Analyse des lokalen Stands
folgt eine Bindungsprüfung mit beiden erzeugten Inventar-SBOMs. Pro Build
und Paketidentität zählt ausschließlich `ARTIFACT_CONFIRMED` als positiver
Nachweis. `BUILD_INCLUDED` reicht dafür nicht aus. Ein Eintrag mit einem
unbekannten Alias oder Platzhalter ist keine richtige Paketidentität.
Ein falscher Versionsnachweis ist hier eine falsche Bestätigung, bei der
derselbe Paketname mit anderer Version im Soll vorkommt. Die Definition
entspricht der [Auswertung](lab/scoring.mjs) mit der bestätigten Menge
als Vorhersage.

## Ergebnisse auf macOS arm64 mit Node.js 26.15.1

| Reihe | Stand | Richtige Bestätigungen | Falsche Bestätigungen | Fehlende Bestätigungen | Versionsfehler | Precision | Recall | F1 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 64 Builds | 1.1.0 | 30 | 58 | 610 | 14 | 0,3409 | 0,0469 | 0,0824 |
| 64 Builds | Änderung | 416 | 0 | 224 | 0 | 1,0000 | 0,6500 | 0,7879 |
| 48 Workspace-Auswahlen | 1.1.0 | 14 | 70 | 178 | 28 | 0,1667 | 0,0729 | 0,1014 |
| 48 Workspace-Auswahlen | Änderung | 168 | 0 | 24 | 0 | 1,0000 | 0,8750 | 0,9333 |
| 48 Störungen | 1.1.0 | 42 | 42 | 534 | 0 | 0,5000 | 0,0729 | 0,1273 |
| 48 Störungen | Änderung | 252 | 0 | 324 | 0 | 1,0000 | 0,4375 | 0,6087 |

Die 64 Builds umfassen 768 mögliche Paketentscheidungen mit 640
tatsächlichen Beiträgen. Bei unveränderten Installationen stimmen nach
der Änderung alle 768 aufgelösten Identitäten. 352 Auslieferungsfragen
bleiben offen, davon 128 tatsächlich nicht eingebundene Pakete. Das
Verfahren nimmt in diesem Versuch keine Ausschlüsse vor. Von den
224 nicht bestätigten Beiträgen entfallen 192 auf die Variante ohne Maps.
Die übrigen 32 treten nach der Minifizierung mit Webpack auf. Für deren
Unterabhängigkeiten fehlt die erforderliche Positionszuordnung. In der
lesbaren Variante wurden alle 192 Beiträge bestätigt.

Die 48 Workspace-Auswahlen verwenden dieselben 16 minifizierten Builds
mit Maps, jeweils aus Sicht einer der drei Anwendungen. Für die 48
Störungen werden an diesen Builds die Zustandsdatei entfernt, ein
Installationsort doppelt belegt oder die Quelldeklarationen der Kopien
nach dem Build umbenannt. Die archivierten Auswertungen zeigen für keine
der gestörten Kopien eine Bestätigung. In den gestörten Aliasfällen
bleiben 144 aufgelöste Bezeichnungen im Lockfile von den tatsächlichen
Paketnamen verschieden. Cradle kennzeichnet die unsichere Identität.
Die Zusatzreihen teilen die erzeugten Dateien und werden getrennt von
der Hauptreihe ausgewiesen.

## Reproduktion und Fehlversuche

Die [Ausführungsanleitung](../CONTRIBUTING.md) nennt die beiden
zusätzlich benötigten CLI-Dateien. Die [Erstmessung des dokumentierten
Verfahrens](qa/yarn-locators.json) enthält neben den Paketentscheidungen
auch Prüfsummen der JavaScript-Ausgaben, der Installationsangaben, der
Quellen des Werkzeugs und des Versuchsprogramms. Eine
[Wiederholung](qa/yarn-repeat.json) auf macOS und je ein Neuaufbau unter
Debian mit Node 22.23.2 und Alpine mit Node 24.21.0 ergaben dieselben
160 Entscheidungen je Lauf. Die Lockdateien und Zustandsdateien waren
für die jeweiligen Projekte identisch. Jede Wiederholung prüfte 320
Bindungen. Der [Archivtest](lab/qa.test.mjs) berechnet die Zählwerte
aus den Einzelbeobachtungen neu.

In allen Wiederholungen unterschieden sich vier Rohprüfsummen vom ersten
Lauf. Ein Dateivergleich der lesbaren Vite-Ausgaben zeigte veränderliche
Pfadkommentare und den dadurch veränderten Namen der verlinkten Map.
Der erste Diagnoseversuch berücksichtigte nur einen Elternverweis
`../`. Im anderen temporären Verzeichnis stand `../../`. Die zusätzliche
Prüfsumme `portable` ersetzt die betroffenen Kommentare mit den bekannten
drei Anwendungspfaden und den Map-Dateinamen. Die Ermittlung der
Sollwerte und die Analyse verwenden durchgehend die Originaldateien.
Alle zusätzlichen Prüfsummen stimmten nach dieser Korrektur überein.

Eine nachfolgende Gegenprobe verschob das von Yarn erzeugte
`node_modules` vollständig in ein Auslieferungsverzeichnis. Die erste
Regel für nicht verifizierte Installationsorte verwarf auch den Fall,
in dem das ausgelieferte Paket selbst ein Manifest und ausführbaren
Inhalt enthielt. Damit fiel eine in 1.1.0 funktionierende Zuordnung aus.
Die Korrektur trennt den einzelnen Modulpfad von einer dokumentierten
Verzeichniskopie. Für das Gesamtverzeichnis, `node_modules` und das
Paketverzeichnis selbst bestätigte der Kontrolllauf jeweils `ui@2.0.0`.
In jeder Ansicht bestanden beide SBOM-Bindungsprüfungen. Mit zwei
gleich passenden Kopien, anderem Namen, anderer Version oder fehlendem
Paketinhalt blieb die Zuordnung in den ergänzenden Tests offen.

Der erste Linux-Aufbau scheiterte beim Laden von `yarn.js` als ESM
innerhalb des Testprojekts. Nach dem Wechsel zu CommonJS verhinderte
der CI-Modus die erstmalige Erzeugung einer Lockdatei. Das Programm
schreibt die zuvor per SHA-256 geprüften CLI-Bytes als `yarn.cjs` und
erlaubt die Ersterzeugung ausschließlich im Prozess der künstlichen
Installation. Diese Vorversuche gingen nicht in die Zählwerte ein.

## Grenzen

Die Projekte stammen aus der Fehlersuche. Auch die Beispiele mit
abweichenden Installationsnamen waren während der Entwicklung bekannt.
Es gibt keinen unabhängigen Nachweis für eine Übertragbarkeit der
Trefferquoten auf fremde Projekte. Das Format der Yarn-Zustandsdatei
wurde in der angegebenen Version beobachtet. Andere Versionen,
PnP-Archive, gleichzeitige Änderungen während des Lesens und ein
gemeinsam ausgetauschtes Paar aus Installation und Quellverzeichnis
sind damit nicht abgesichert. Ein identischer Name mit gleicher Version
beweist keine Bytegleichheit des gesamten Pakets. Der zusätzliche
Test für `--match-sources` vergleicht nur die konkret eingebettete
Quelldatei mit den erreichbaren Kopien.
