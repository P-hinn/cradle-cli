# Welche Installation belegt ein gemeinsamer Quelltext?

## Fragestellung und Versuchsstände

Am 28.12.2026 (UTC) wurde nach der Hauptstudie ein Widerspruch bei
drei installierten Versionen untersucht. Eine Source Map nennt die
erste Installation. Ihre eingebettete Datei passt bytegenau zu den
beiden anderen. Kann Cradle die erste Zuordnung verwerfen, ohne eine
der beiden passenden Versionen zu erraten?

Der [Versuch E20](EXPERIMENT_LOG.md) vergleicht das veröffentlichte
`cradle-cli@1.1.0` mit dem lokalen Entwicklungsstand. D+ bezeichnet in
beiden Fällen die kombinierte Auswertung mit `--match-sources`. In einer
dritten Auswertung aktiviert `--review-versions` denselben Abgleich
und eine zusätzliche Bedingung für konkurrierende Installationen.
Die [Wiederholungsdaten](qa/version-repeat.json) enthalten unter
`source` die Prüfsummen von Engine, Implementierung und Versuchsaufbau.
Die Versionsnummer allein unterscheidet die beiden Programmstände nicht.

## Fehler und verworfene Regel

1. Bisher beendete der lokale Vergleich seine Arbeit, sobald die Zahl
   der passenden Dateien von eins abwich. Anschließend konnte der Pfad
   der Map oder eine nachträgliche Ergänzung aus dem Build genau die
   Installation bestätigen, deren Bytes abwichen. In vier der ersten
   neun CLI-Tests führte das zur falschen Version. Vier weitere Tests
   beanstandeten den fehlenden Hinweis auf die Zahl der Treffer.
2. Jetzt bleibt die Menge der passenden Installationen bis zur Zuordnung
   des Ausgabemoduls erhalten. Widerspricht die gewählte Installation
   allen Treffern eines vollständigen Vergleichs, entsteht
   `source-version-conflict`. Ein positiver Build-Beitrag kann
   `BUILD_INCLUDED` weiter begründen. Es folgt kein Ausschluss.
   Transformierte Dateien ohne bytegleichen Treffer ergeben für sich
   keinen solchen Widerspruch.
3. Eine erste optionale Regel forderte weitere Belege nur bei mehreren
   nachgewiesenen Bytegleichheiten. Vier Gegenproben zeigten den Fehler.
   Eine fehlende Vergleichsdatei, zwei fehlende Dateien, veränderte
   Dateien oder fehlender eingebetteter Text konnten die Prüfung
   umgehen. Die stärkere Aussage hing damit vom Wegfall einer
   Prüfmöglichkeit ab.
4. Die überarbeitete Option knüpft an mehrere aufgelöste Installationen
   desselben Namens im ausgewählten Graphen an. Zur Bestätigung über eine
   Map muss entweder genau eine lokale Datei vollständig passen oder ein
   eindeutiger positiver Modulbeitrag dieselbe Installation in derselben
   Ausgabe stützen. Es zählt der ganze paketrelative Modulpfad, bei
   lokalen Workspace-Dateien der ganze Projektpfad. Fehlt diese Stützung
   bei einer konkreten Zuordnung, bleibt der Befund als `unbound` mit
   `uncorroborated-version` erhalten. Schon mehrdeutige Pfade bleiben
   ungeklärt. Weitere unabhängige Modulbefunde können weiterhin zählen.

## Konstruktion der Sollwerte

Das [Versuchsprogramm](lab/shared-sources.mjs) baut ausschließlich eigene
Testprojekte mit Vite, esbuild, Rollup und Webpack. Im Projekt liegen
drei Versionen von `@control/shared`. Version 1.0.0 am Projektstamm
liefert einen anderen Wert als die verschachtelten Versionen 2.0.0 und
3.0.0. Deren Moduldateien sind bytegleich. Das Anwendungsmodul importiert
über `issuer` die Version 2.0.0.

Die erste Reihe mit einem String-Literal ergab bei Vite auch ohne
Minifizierung nur einen Eintrag in der Quelldateiliste und keine
zugeordnete Position. Alle 16 Auswertungen dieser beiden Vite-Builds
blieben offen. Der zweite Quelltext verwendet `Object.freeze` und
einen Objektwert. Die erste Reihe wurde beibehalten.

Für jede Kombination aus vier Bundlern, zwei Quelltexten und zwei
Minifizierungseinstellungen wurden ein Ausgangsbuild und drei weitere
Builds mit je genau einer geänderten Moduldatei erzeugt. Nur die
Änderung an Version 2.0.0 änderte den Testwert im JavaScript. Der
Kontrollwert wird als Text aus dem emittierten Skript gelesen. Das
Skript wird nicht ausgeführt. Die Versionsentscheidung stammt damit
weder aus der Map noch aus der Metadatenauswertung.

Die 16 Ausgangsbuilds erhielten je vier Schreibweisen des Map-Pfads.
Neben dem Original wurden ein verkürzter Pfad, ein Verweis auf die
abweichende Version 1.0.0 und ein Verweis auf die bytegleiche Version
3.0.0 verwendet. Die Modulbeiträge blieben unverändert, entfielen
oder wurden auf 1.0.0 bzw. 3.0.0 umgeschrieben. Das Vite-Manifest
enthält den betreffenden Modulpfad nicht. Diese beiden Eingriffe
entfallen dort. Innerhalb jedes Ausgangsbuilds bleibt das JavaScript
bei allen Eingriffen bytegleich.

## Ergebnisse der gezielten Kontrolle

Die [Messdaten](qa/shared-sources.json) enthalten 64 Builds einschließlich
der Eingriffskontrollen. Die 224 Auswertungen auf 16 Ausgangsbuilds sind
voneinander abhängig. Sie liefern keine Häufigkeit für reale Projekte.
Positiv zählt hier ausschließlich `ARTIFACT_CONFIRMED` für das
untersuchte Paket. Jede Zeile hat genau eine richtige Version.

| Verfahren | 2.0.0 richtig | 1.0.0 falsch | 3.0.0 falsch | Offen | Precision | Recall | F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.1.0 D+ | 64 | 64 | 64 | 32 | 0,3333 | 0,2857 | 0,3077 |
| Entwicklung D+ | 64 | 0 | 64 | 96 | 0,5000 | 0,2857 | 0,3636 |
| Entwicklung mit Versionsprüfung | 24 | 0 | 24 | 176 | 0,5000 | 0,1071 | 0,1765 |

Eine falsche Version zählt im versionsgenauen Vergleich sowohl als
falscher Treffer als auch als verfehlter Sollwert. Offen bedeutet, dass
keine der drei Versionen bestätigt wurde. In keiner Auswertung wurde
eine der Versionen als ausgeschlossen eingestuft.

| Build-Angaben | Auswertungen | D+ richtig | D+ falsch | Mit Prüfung richtig | Mit Prüfung falsch |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fehlend | 64 | 14 | 14 | 0 | 0 |
| Unverändert | 64 | 26 | 14 | 24 | 0 |
| Auf 1.0.0 geändert | 48 | 12 | 12 | 0 | 0 |
| Auf 3.0.0 geändert | 48 | 12 | 24 | 0 | 24 |

Beide Spaltenpaare beziehen sich auf den Entwicklungsstand. Die
zusätzliche Regel half bei unveränderten Metadaten. Über alle
Eingriffe blieb die Precision gleich und der Recall sank. Alle 24
verbleibenden Fehlzuordnungen unter der zusätzlichen Regel entstanden
bei Metadaten, die auf die bytegleiche 3.0.0 umgeschrieben waren.
Dabei war der Map-Pfad entweder verkürzt oder ebenfalls falsch.
Die Regel bleibt deshalb optional. Zwei voneinander abhängige
Herkunftsangaben ersetzen keinen unabhängigen Produktionsnachweis.

## Wiederholung auf den bekannten Fällen

Im [zweiten Versuch](lab/version-review.mjs) wurden dieselben
44 Entwicklungsfälle und 100 früheren Validierungsfälle der Hauptstudie
erneut erzeugt. Diese Fälle sind inzwischen bekannt. Die Wiederholung
ist keine unabhängige Validierung einer neuen Hypothese. Jede der vier
Konfigurationen wurde zweimal auf denselben Eingaben ausgeführt.
Die Standardauswertung wurde zusätzlich mit dem ursprünglichen
Worker in einem eigenen Prozess abgeglichen.

Die [Ergebnisse](qa/version-review.json) verwenden wieder die Definition
der Hauptstudie. Schon `BUILD_INCLUDED` gilt als positive Prognose.
Die Artefaktbestätigungen werden zusätzlich separat ausgewiesen.

| Bekannte Validierung | TP | FP | FN | F1 | Bestätigt | Davon falsch | Auslieferung ungeklärt |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| D+ | 322 | 6 | 106 | 0,8519 | 271 | 4 | 501 |
| D+ mit Versionsprüfung | 322 | 6 | 106 | 0,8519 | 271 | 4 | 501 |
| D+ mit Re-Export-Prüfung | 322 | 5 | 106 | 0,8530 | 267 | 0 | 505 |
| Beide Prüfungen | 322 | 5 | 106 | 0,8530 | 267 | 0 | 505 |

Die Versionsprüfung allein änderte in beiden Datensätzen keine
Entscheidung. Die übrigen Abweichungen entsprechen den vier bereits
untersuchten [Re-Export-Fällen](QA_PRUEFUNG.md). Auf den 44
Entwicklungsfällen ergaben alle Varianten 155 richtige Prognosen,
keine falsche und 65 verfehlte Sollwerte.

## Systemvergleich und Laufzeit

Auf macOS mit Node 26.15.1, Debian mit Node 22.23.2 und Alpine mit
Node 24.21.0, jeweils arm64, stimmten die 224 Auswertungen der
Dreifachinstallation einschließlich der gespeicherten Skriptprüfsummen
überein. Für die bekannten Fälle stimmten die Kennzahlen und die
Entscheidungsänderungen überein. Die Rohhashes der Validierungsfälle
konnten abweichen.

Der wiederholte [Paarvergleich](QA_ABGLEICH.md) mit 1.1.0 prüfte
pro System 1.504 Analysen und 9.024 SBOMs. In allen 752 Paaren
stimmten die bewerteten Entscheidungen auf denselben Eingaben überein.
550 Paare hatten gleiches JSON. Die abweichenden Felder hatten
dieselbe Verteilung wie in E18. Gegenüber dem Archiv unterschieden
sich je nach System 7, 6 und 7 Validierungseingaben. In der getrennten
Regression unter macOS waren 8 Validierungseingaben verändert,
541 von 752 Analysehashes entsprachen dem Archiv. Über drei
Wiederholungen waren alle Entscheidungen stabil. Die zwölf weiteren
Kontrollreihen mit 7.067 Fällen bestanden den erneuten Vergleich.

Auch die Ergebnisprüfsummen der 21 Aufgaben aus E18 blieben erhalten.
Die erneute Laufzeitprobe verwendet fünf Prozesse pro Aufgabe und
vergleicht den Median mit dem unveränderten 1.1.0. Sie misst die
regulären Aufgaben aus E18. Die Zeiten isolieren nicht den Aufwand der
optionalen Versionsprüfung.

| Aufgabe | 1.1.0 in ms | Entwicklung in ms | RSS 1.1.0 in MiB | RSS Entwicklung in MiB |
| --- | ---: | ---: | ---: | ---: |
| 1.500 Maps | 411,44 | 24,70 | 83,73 | 90,39 |
| 2.000 kleine Dateien prüfen | 183,60 | 81,02 | 83,31 | 84,00 |
| 6 × 32 MiB prüfen | 132,28 | 103,03 | 267,53 | 77,17 |
| SPDX mit 1.000 Namen und je vier Kopien | 4,88 | 4,93 | 92,03 | 92,39 |
| 4.000 Pakete mit demselben Namen in SPDX | 655,94 | 4,95 | 93,66 | 91,41 |

Die [Ausgangsdaten](qa/benchmark-e20-base.json) und der
[neue Lauf](qa/benchmark-e20-bench.json) sowie die SPDX-Proben für
[1.1.0](qa/benchmark-e20-spdx-base.json) und den
[Entwicklungsstand](qa/benchmark-e20-spdx.json) enthalten die
Einzelmessungen. Die Laufzeiten schwanken gegenüber E18, insbesondere
auf der Ausgangsversion. Der Rechner war nicht für die Messung isoliert.
Für mehrere Aufgaben nahm der Speicherbedarf zu. Die kleine
Zeitdifferenz in der Zeile mit vier Kopien erlaubt keine belastbare
Aussage über die Richtung einer Veränderung.

## Technischer Testabgleich am 28.12.2026

Auf den folgenden fünf arm64-Umgebungen bestanden jeweils Lint- und
Typprüfung, 2.797 Tests in 119 Projektdateien, 38 Labortests, Build,
Paketinstallation und die Prüfung des Workflow-Beispiels. Das
Paketbeispiel erfasste sieben Pakete in 336 Dateien. Die beiden
SBOM-Formate des separaten Express-Beispiels ergaben im Vergleich
vier unveränderte Komponenten.

| System | Node.js |
| --- | --- |
| macOS | 22.20.0, 24.14.0, 26.15.1 |
| Debian | 22.23.2 |
| Alpine | 24.21.0 |

Eine zunächst als Node 26 bezeichnete zusätzliche Installation benutzte
laut Protokoll tatsächlich noch Node 24. Sie wurde verworfen. Unter
geprüfter Node-Version 26.15.1 bestand der Test im Arbeitsverzeichnis
und nach separatem Git-Checkout der 595 vorgesehenen Dateien. Unter
Node 22.9.0 wurde zusätzlich das installierte Paket mit den
Kontrollprogrammen geprüft. Ein nativer Windows-Lauf war nicht verfügbar.

Die V8-Messung mit Vitest unter Node 26.15.1 erfasste `src/**/*.ts`
und ergab 7.546 von 7.603 Zeilen, 8.427 von 9.027 Zweigen und 1.356
von 1.356 Funktionen. Das entspricht 99,25 %, 93,35 % und 100 %.
Die Abdeckung erfasst ausgeführte Stellen und liefert keine Garantie
für die Vollständigkeit der inhaltlichen Prüfungen.

Die npm-Prüfung meldete für 179 Abhängigkeiten im Projekt und 254 im
Labor zum Prüfzeitpunkt keine bekannten Schwachstellen. Die vier
direkten Laufzeitabhängigkeiten und die Lockdatei des Projekts blieben
unverändert. Das lokale Paket enthält 13 Dateien und ist komprimiert
289.121 Byte groß. Die lokalen Übergänge von 1.1.0 auf 1.2.0-rc.1 und
anschließend 1.2.0 wurden separat in einer Wegwerfkopie geprüft. Die
Versionsnummern dieser Probe bezeichnen keine Veröffentlichungen.

## Reproduktion

Nach Installation der Entwicklungsabhängigkeiten im Projekt und im
Labor wird ein vertrauenswürdig installiertes `cradle-cli@1.1.0` mit
seinen Abhängigkeiten als Vergleich benötigt. Das Labor prüft die
beiden hinterlegten Hashes vor dem Laden dieser Version. Die
Messprogramme legen neue Dateien in `research/lab/out/` an. Die
archivierten Daten bleiben erhalten.

```sh
npm run build
node research/lab/shared-sources.mjs /path/to/node_modules/cradle-cli/dist --check
node research/lab/version-review.mjs
npm --prefix research/lab test
node scripts/benchmark.mjs --compare research/qa/benchmark-e20-base.json research/qa/benchmark-e20-bench.json
node scripts/benchmark.mjs --compare research/qa/benchmark-e20-spdx-base.json research/qa/benchmark-e20-spdx.json
```

Für den erneuten Systemvergleich gelten die [Befehle aus E18](QA_ABGLEICH.md#reproduktion).
Offen bleibt, wie häufig falsche Herkunftsangaben aus voneinander
unabhängigen Werkzeugen tatsächlich zusammenfallen. Hier wurde diese
Übereinstimmung absichtlich hergestellt.
