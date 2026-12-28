# Kontrollversuch mit installierten npm-Paketen

## Ausgangspunkt und Versuchsabgrenzung am 28.12.2026 (UTC)

Die [Verzeichnisprobe](QA_KONTROLLEN.md#tatsächlich-installierte-npm-pakete)
enthielt Bibliotheken, die ausschließlich JSON-Daten bereitstellen.
Die Anschlussfrage ist, ob solche Paketbeiträge auch nach dem Bündeln
mit JavaScript einer konkreten Version zugeordnet werden. Der Versuch
verwendet unveränderte installierte Abhängigkeiten des Hauptprojekts in
einem neu erzeugten Testprojekt. Es wird keine fremde Build-Konfiguration
gelesen und keine erzeugte JavaScript-Datei ausgeführt.

Dies ist eine ergänzende Kontrolle mit bereits bekannten Paketen.
Im Vorversuch bestätigte esbuild zwei Datenpakete, bei Vite und Webpack
blieben die entsprechenden Bestätigungen aus. Zwei Schwierigkeiten
erforderten eine Anpassung des Versuchsaufbaus.

1. Der zuerst gewählte Eintrag `BSD-2-Clause-pos-unchanged` kam in
   `spdx-license-ids` 3.0.24 der separaten Installation vor, fehlte aber
   in 3.0.23 der Projekt-Lockdatei. Der Versuch prüft deshalb vor jedem
   Build, ob jeder gewählte Text in genau einem der sechs Paketordner
   des Versuchs vorkommt.
2. Rollup konnte mit der bisherigen Plugin-Kombination die unveränderten
   JSON-Listen nicht als Standardexport importieren. Für diesen Versuch
   wird ein eigener Lader ausschließlich für die beiden bekannten
   Datenpakete verwendet. Er liefert die gelesene Zeichenkettenliste
   als Standardexport und erfindet keine Zuordnungspositionen.
   Diese Konfiguration begrenzt die Aussage über Rollup. Die Skripte und
   Parameter der ursprünglichen Validierung bleiben unverändert.

## Festgelegte Auswertung für die Kontrollreihe

Für jeden der vier Bundler werden fünf Programme erzeugt. Alle haben
dieselben vier direkten und zwei transitiven Abhängigkeiten. Die drei
vollständigen Varianten sind lesbar, minifiziert oder mit verzögertem
Import des SPDX-Parsers. Eine weitere Variante verwendet nur `semver`.
Die fünfte markiert `semver` als extern und bindet die übrigen
Bibliotheken ein. Die erwarteten Mengen umfassen entsprechend sechs,
sechs, sechs, eine und fünf Versionen pro Bundler.

Der Kontrollweg sucht für jedes Paket einen vorher festgelegten,
innerhalb dieses Korpus eindeutigen Text in den ausgelieferten
JavaScript-Dateien. Maps und Exporte des Bundlers werden dafür nicht
verwendet. Der Lauf bricht bei Widerspruch zwischen den gefundenen
Texten und den erwarteten Importvarianten ab. Die Prüfung kontrolliert
den Versuchsaufbau. Sie ersetzt keine allgemeine Herkunftsprüfung
und liefert für beliebige Negativfälle keinen Ausschlussbeweis.
Eine andere Version desselben Pakets könnte denselben Text enthalten.
Für diese Kontrolle ist genau eine Installation pro Paket vorgegeben.

Dieselbe Ausgabe wird mit den vorhandenen und den nachträglich
entfernten Source Maps beurteilt. Die Dateihashes der Skripte dürfen
sich dabei nicht ändern. Die Methoden A, B, C, D und D+ verwenden
die [bisherige Messroutine](lab/worker.mjs) und
[Auswertung](lab/scoring.mjs) mit je drei getrennten Prozessen.
Ein Vollständigkeitsanspruch wird nicht erhoben. Geplant sind 20
Builds, 40 Ansichten, 200 Ergebnisgruppen und 600 Prozessmessungen.
Laufzeiten erfassen die Analyse ohne den Bundler. Die Speicherwerte
sind die Spitzenwerte der einzelnen Prozesse. Bestätigungen werden
getrennt von positiven Vorhersagen ausgewiesen. Ausgewertet werden
Paketversionen pro Ansicht, keine Funktionsaufrufe und keine Byteanteile.

## Messung am 28.12.2026 (UTC)

Der Lauf von 06:47 bis 06:48 UTC auf macOS mit Node.js 26.15.1 (arm64)
lieferte alle 600 [Prozessmessungen](qa/catalogues.csv). Die
[Einzelergebnisse](qa/catalogues.json) enthalten die Eingabeprüfsummen,
Marker je Datei, Entscheidungen und Messwerte. Für alle 200 Gruppen
stimmten die drei Entscheidungslisten und die Prüfsummen der jeweiligen
Analyse überein. Das prüft Wiederholungen am selben Build.
Die 40 Ansichten umfassen 240 Kandidaten, davon 192 im Sollbestand.

| Verfahren | TP | FP | FN | Precision | Recall | F1 | Offen | Bestätigt |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A · Lockdatei | 192 | 48 | 0 | 0,800 | 1,000 | 0,889 | 0 | 0 |
| B · Build-Metadaten | 144 | 0 | 48 | 1,000 | 0,750 | 0,857 | 96 | 0 |
| C · Source Maps | 72 | 0 | 120 | 1,000 | 0,375 | 0,545 | 168 | 72 |
| D · Kombination | 160 | 0 | 32 | 1,000 | 0,833 | 0,909 | 80 | 72 |
| D+ · Mit Installationsabgleich | 160 | 0 | 32 | 1,000 | 0,833 | 0,909 | 80 | 72 |

„Offen“ zählt Kandidaten ohne positive Vorhersage und ohne Ausschluss.
Die Auslieferung blieb für 240 Kandidaten bei A und B sowie 168 bei
C, D und D+ ungeklärt. In dieser Reihe gab es keine Ausschlüsse,
falschen Bestätigungen oder erkannten Versionsfehler. Der Versuchsaufbau
fordert die Trennung verschiedener Versionen eines Pakets nicht heraus.

| Verfahren | Median in ms | 95. Perzentil in ms | Median des maximalen RSS in MiB | Höchster RSS in MiB |
|---|---:|---:|---:|---:|
| A | 6,21 | 8,72 | 74,97 | 75,25 |
| B | 8,49 | 11,17 | 75,41 | 77,25 |
| C | 10,70 | 22,55 | 76,88 | 92,58 |
| D | 11,79 | 27,18 | 77,13 | 91,11 |
| D+ | 11,93 | 24,27 | 77,59 | 91,44 |

Je Bundler und Ansichtstyp waren 24 Beiträge erwartet. Mit Maps
bestätigte D alle 24 bei esbuild und je 16 bei Vite, Webpack und
Rollup. In diesen drei Gruppen fehlten jeweils die acht Bestätigungen
für die Datenpakete. Bei Webpack und Rollup gab es dafür Build-Belege.
Ohne Maps sank die Zahl der Bestätigungen überall auf null. Die
Build-Metadaten reichten bei esbuild, Webpack und Rollup für je 24
positive Vorhersagen. Das Vite-Manifest ergab hier keine einzige.
Die 32 fehlenden positiven Vorhersagen bei D entfielen damit auf Vite.
Diese Beobachtung ist an die vorliegenden Konfigurationen gebunden.

## Folgeversuch mit vertauschten Herkunftsangaben

Im lesbaren esbuild-Bündel änderte sich der Leerraum der Listen.
Minifizierte Dateien enthielten teilweise die kompakte Liste im
Wortlaut. Webpack lieferte sie auch als Zeichenkette für `JSON.parse`.
Daraufhin wurde am selben Tag eine zusätzliche Hypothese geprüft.
Ein positiver Build-Beleg und die vollständige kompakte Zeichenfolge
des Arrays in der genannten Datei könnten die Herkunft bestätigen.

Der [Kontrollversuch](lab/data-origin.mjs) erzeugt Listen aus 64 oder
768 fortlaufenden Kennungen in zwei Schreibweisen. Der erste Import
kommt aus dem npm-Testpaket `catalogue-east`. Ein zweiter Build nutzt
wahlweise ein anderes installiertes Paket oder eine lokal erzeugte
JSON-Datei. Im zweiten Szenario ist nur das erste Paket installiert.
Jeweils esbuild und Webpack erzeugten lesbare und minifizierte Dateien
ohne Maps. Pro Paar wurde zusätzlich zum Abgleich mit den richtigen
Metadaten die zweite Datei mit den echten Metadaten des ersten Builds
ausgewertet. Die erwartete Herkunft stammt aus dem einzigen Import im
jeweiligen Einstiegsskript. Die Gleichheit der Werte folgt aus der
Konstruktion und sagt nichts über die Häufigkeit im Einsatz aus.

Die [16 Paare](qa/data-origin.json) umfassen 32 Builds und 48 Analysen
mit Installationsabgleich. Im Vorversuch schlug die Erwartung fehl,
dass der alte Bericht stets eine Beteiligung meldet. Bei sechs
Vertauschungen erkannte Cradle eine abweichende Dateigröße. Bei den
anderen zehn blieb der frühere Build-Beleg stehen. Dort hätte die
vorgeschlagene Regel zehnmal den falschen Lieferanten bestätigt.
In allen acht minifizierten Paaren waren die Skripte und damit auch
die Analyseergebnisse beim Wiederverwenden des alten Berichts
bytegleich. Vier dieser acht Paare hatten nur ein installiertes Paket.
In keiner der 48 Analysen hat die bestehende Regel die Auslieferung
bestätigt oder ausgeschlossen. Sie lässt auch die richtigen Fälle offen.

Die Zusatzregel wurde verworfen. Ein genauerer Abgleich des Listeninhalts
allein kann diese Herkunftsfrage für die bytegleichen Fälle nicht
entscheiden. Zu untersuchen bleibt, wie unabhängige, an denselben Build
gebundene Belege die Zuordnung verbessern können.

## Wiederholung

Die [Anleitung](../CONTRIBUTING.md) nennt die beiden Installationen
und Versuchsaufrufe. Die [Kontrollen des Archivs](lab/qa.test.mjs)
prüfen unter anderem die Paarbildung, Berechnung der Kennzahlen,
Gleichheit der Analysen und Beibehaltung der erwarteten Unsicherheit.
Alle Varianten dieser beiden Reihen waren bei der Nachprüfung bekannt.
Sie werden getrennt von der ursprünglichen Validierung ausgewiesen.
