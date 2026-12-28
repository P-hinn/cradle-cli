# Wiederholungsprüfung vom 28.12.2026 (UTC)

Dieser Bericht dokumentiert E18. Der anschließende
[Abgleich der pnpm-Lizenzen](QA_KONTROLLEN.md#lizenzangaben-je-pnpm-peer-installation)
verwendet diesen Stand als Ausgangspunkt und prüft einen weiteren
Fehler bei der Auswahl der Workspace-Installationen.

## Fragestellung und Vergleichsstände

Welche Paketentscheidungen bleiben nach den Korrekturen gleich, welche
Herkunftsangaben ändern sich und lassen sich die Dateien beider Stände
weiter verarbeiten? Die Prüfungen ergänzen die [erste Nachprüfung](QA_PRUEFUNG.md),
die [Zusatzkontrollen](QA_KONTROLLEN.md), den
[Versuch mit Datenpaketen](QA_PAKETBUENDEL.md) und den
[Yarn-Versuch](QA_YARN.md). Alle Daten waren bei dieser Nachprüfung bekannt.
Sie eignen sich zur Fehlersuche und zur Kontrolle bereits gemessener
Fälle. Eine unabhängige Bestätigung für beliebige Projekte steht aus.

Der Vergleich verwendet die Bibliothek aus `cradle-cli@1.1.0`
([Quellstand](https://github.com/P-hinn/cradle-cli/commit/564a886abb5ce3bd2d42d77cc1c9124847e879ea))
und den lokalen Entwicklungsstand. Die Versionsnummer allein unterscheidet
die Stände nicht. Das [Messprotokoll](qa/final-comparison.json) enthält
die SHA-256-Werte beider JavaScript-Ausgaben sowie von Prüfprogramm und
Schemavalidierung. `source.implementation` umfasst sämtliche TypeScript-Dateien
unter `src` und das Haupt-Lockfile. `source.engine` folgt der engeren
Dateiauswahl der ursprünglichen Studie. Der Protokollhash des Labors
hat sich bereits vor dieser Prüfung wegen des optionalen Werkzeugzweigs
geändert. Siehe E09 und E10 im [Versuchsprotokoll](EXPERIMENT_LOG.md).

## Zwei verschiedene Vergleiche

1. Der [Regressionslauf](qa/regression-final.json) vergleicht neue Messungen
   mit den archivierten Daten. Dafür wurden die Projekte erneut gebaut und
   alle Fall-Methoden-Paare je dreimal in frischen Prozessen ausgewertet.
2. Der [Paarversuch](lab/compatibility.mjs) erzeugt seine eigenen Builds
   und gibt beiden Bibliotheken für jede Methode dieselben Eingaben.
   Die Kontrollen prüfen an beiden Ausgaben die vorhergesagten, bestätigten,
   ausgeschlossenen und konfliktbehafteten Paketversionen, die Problemcodes
   und die Annahme einer vollständigen Inventarliste gegen die archivierten
   Erwartungen. Bei unterschiedlichen Analysehashes zählt der Strukturvergleich
   die betroffenen Felder. Beide Produzenten werden mit dem aktuellen Leser
   geprüft. Die umgekehrte Leserichtung ist nicht Gegenstand des Versuchs.

| Datensatz | Fälle | Gleiche Eingaben im Regressionslauf | Fall-Methoden-Paare | Gleiche Entscheidungen | Gleiche Analysehashes gegen Archiv | Gleiche Analysehashes im Paarversuch |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Entwicklung | 44 | 44 | 228 | 228 | 157 | 157 |
| Bisherige Validierung | 100 | 93 | 524 | 524 | 387 | 393 |

Alle 752 Gruppen blieben innerhalb der drei Wiederholungen stabil.
544 Gruppen lieferten denselben Analysehash wie im Archiv. Bei identischen
Eingaben für beide Programme waren 550 von 752 Analysen bytegleich.
Die erste Auswertung des Paarversuchs benutzte das Repository als
Arbeitsverzeichnis. Damals wichen die Eingabehashes in 11 Entwicklungs-
und 32 Validierungsfällen von der Studie ab. Nach Übernahme des
Arbeitsverzeichnisses aus `study.mjs` blieben in der protokollierten
macOS-Messung 0 und 8 Abweichungen. Unter Linux waren es 0 und 9.
Betroffen waren Webpack und Rollup. Die Paare vergleichen jeweils denselben
Dateistand, auch wenn dieser vom Archiv abweicht. Die einzelnen
Fallkennungen stehen unter `inputsChanged`. Ein frischer Build kann andere
Bytes erzeugen.

Die 202 abweichenden Analysepaare betrafen sechs Felder. Für die Zählung
wird jeder geänderte oder ergänzte Eintrag an seiner Position erfasst.
Mehrere Einträge können zur selben Analyse gehören. Ein geänderter Platz
in einer Liste ist keine zusätzliche Paketentscheidung.

| Feld | Entwicklung | Bisherige Validierung |
| --- | ---: | ---: |
| `issues[].detail` | 4 | 12 |
| `components[].evidence[].positions` | 6 | 15 |
| `components[].evidence[].detail` | 66 | 137 |
| `components[].uncertainties[]` | 66 | 123 |
| `components[].evidence[].module` | 0 | 9 |
| `components[].conflicts[]` | 0 | 8 |

Beispiele sind die Erläuterung zur Namensableitung bei externen Imports,
strenger gezählte Positionen in Maps und der führende Schrägstrich bei
fremden Installationspfaden. Der Pfad bleibt im Nachweis erhalten. Die
Konfliktprüfung desselben Moduls innerhalb derselben Installation kann
ihn dennoch einem relativen Gegenbeleg zuordnen.

**Gleiche Entscheidungen können dieselben Fehler enthalten.** D+ lieferte
auf den 100 bekannten Validierungsfällen wieder 322 richtige und sechs
falsche positive Vorhersagen sowie 106 übersehene Vorkommen. Vier der
sechs falschen Vorhersagen waren unzutreffende Bestätigungen einer
Re-Export-Fassade. Die [optionale Prüfung](QA_PRUEFUNG.md#zusatzversuch-mit-reinen-esm-re-exporten)
änderte wieder vier dieser 100 Fälle und vier von 28 Kontrollen.
Diese Zusatzprüfung ist kein Nachweis zur Herkunft beliebiger Wrapper.

## Lesen, Schemaprüfung und Bindung

Je Produzent wurden 752 Analysen gespeichert, erneut gelesen, mit sich
selbst verglichen und gegen ihre Artefakte geprüft. Ohne untersuchte
Datei muss der Leser `unverifiable` liefern. Zu jeder Analyse wurden das
aufgelöste und das bestätigte Inventar jeweils als CycloneDX 1.6,
CycloneDX 1.7 und SPDX 2.3 erzeugt. Die Prüfschritte umfassen das
passende JSON-Schema, den Rückimport, Paketnamen und Versionen samt
Häufigkeiten, Produkt und Bindung an die Analyse.

| System, jeweils arm64 | Analysen | SBOMs | Fehler der geprüften Bedingungen |
| --- | ---: | ---: | ---: |
| [macOS, Node 26.15.1](qa/final-comparison.json) | 1.504 | 9.024 | 0 |
| [Debian, Node 22.23.2](qa/final-comparison-glibc.json) | 1.504 | 9.024 | 0 |
| [Alpine, Node 24.21.0](qa/final-comparison-musl.json) | 1.504 | 9.024 | 0 |

Die Linux-Läufe verwendeten Container. Die drei Systeme wiederholen
dieselben Aufgaben. Die Bindungsprüfung prüft keine Signatur und belegt
weder die Authentizität der Build-Metadaten noch den vollständigen
Abhängigkeitsgraphen im ausgelieferten Programm.

Die [zwölf Zusatzreihen](qa/recheck-final.json) umfassten 7.067 Fälle.
Vier Zeilen in `output-loss` und acht in `notices` wichen im Rohvergleich
ab. Sie betreffen die in Vite-Ausgaben enthaltenen Dateikennungen.
Die [Vergleichsregeln](lab/qa.mjs) behalten die tatsächlichen Dateinamen
für die Zuordnung bei und prüfen die fachlichen Ergebnisse getrennt.
Ein Fehler in einer dieser Prüfungen bricht den Lauf ab.

## Laufzeit und Speicher

Das [Messprogramm](../scripts/benchmark.mjs) verwendete auf einem
Apple M4 Pro unter macOS mit Node.js 26.15.1 je Aufgabe und Stand
fünf frische Prozesse. Die Tabellen nennen Mediane. Die Zeit der
Programmierschnittstelle beginnt nach der Erzeugung der Eingaben.
Bei der CLI gehören Programmstart und Dateizugriffe dazu. Die RSS-Spalte
beruht jeweils auf dem bisherigen Prozesshöchstwert einschließlich
Vorbereitung. Die großen Binärdateien sind dünn belegte Dateien. Die
Messung erfasst weder eine garantierte Obergrenze noch die Leistung
eines Netzlaufwerks.

Die Einzelwerte der zehn Aufgaben sind für
[1.1.0](qa/benchmark-final-baseline.json) und den
[Entwicklungsstand](qa/benchmark-final-current.json) abgelegt. Dazu
kommen die drei SPDX-Aufgaben für [1.1.0](qa/benchmark-spdx-baseline.json)
und den [Entwicklungsstand](qa/benchmark-spdx-current.json). Bei allen
13 Aufgaben stimmten die Prüfsummen der verglichenen Ergebnisse überein.

| Aufgabe | 1.1.0 in ms | Neu in ms | RSS 1.1.0 in MiB | RSS neu in MiB |
| --- | ---: | ---: | ---: | ---: |
| 1.500 getrennte Maps | 271,08 | 25,24 | 84,97 | 90,52 |
| 350.000 Segmente einer Zeile | 27,02 | 17,38 | 89,38 | 90,22 |
| 16.384 Module | 109,45 | 51,07 | 119,30 | 103,66 |
| Kette mit 3.000 Knoten | 26,83 | 1,84 | 177,06 | 85,17 |
| 1.600 VEX-Zuordnungen | 251,16 | 2,80 | 79,86 | 77,00 |
| Yarn Classic mit 6.000 Entwicklungsabhängigkeiten | 75,54 | 18,98 | 145,08 | 95,53 |
| 2.000 kleine Dateien analysieren | 205,63 | 105,97 | 95,23 | 90,78 |
| 2.000 kleine Dateien prüfen | 214,29 | 88,19 | 83,88 | 84,62 |
| 6 × 32 MiB analysieren | 142,41 | 114,55 | 268,34 | 77,42 |
| 6 × 32 MiB prüfen | 148,00 | 102,83 | 267,42 | 77,38 |
| SPDX mit 4.000 verschiedenen Namen | 4,51 | 4,89 | 90,08 | 89,92 |
| SPDX mit je vier gleichnamigen Kopien | 5,05 | 4,86 | 92,16 | 92,38 |
| SPDX mit 4.000 gleichnamigen Kopien | 789,86 | 5,25 | 94,06 | 92,16 |

Ein besonders ungünstiger Fall waren identische SPDX-Bezeichner.
Die bisherige Suche probierte für jede Kopie die bereits vergebenen
Suffixe erneut aus. Ein Zähler je Grundbezeichner führt die Suche jetzt
fort. Zuvor trennte ein Zwischenstand das Reservieren und Schreiben
der Einträge in zwei Durchläufe. Das half bei vielen Kopien, verteuerte
aber auch den Normalfall. Die jetzige Variante vergibt die Kennung
beim Schreiben und behält die Prüfung auf Kollisionen bei. Für 4.000
verschiedene Namen war auch sie in diesem Lauf geringfügig langsamer.
Der Vorteil bei extrem vielen Kopien lässt sich nicht auf gewöhnliche
Inventare übertragen.

Die kleinere Laufzeit für viele Maps geht hier mit mehr Speicher einher.
Auch die CLI mit vielen Workspaces benötigt teils etwas mehr Speicher.
Cache, Dateisystem und zeitliche Reihenfolge der Läufe beeinflussen
die Werte. Eine statistische Aussage über kleine Unterschiede lässt
sich aus diesen fünf Einzelwerten nicht ableiten.

### Workspaces mit 512 Mitgliedern

Bei dieser [gesonderten Wiederholung](QA_KONTROLLEN.md#einlesen-der-workspace-manifeste)
stammt der [Ausgangsstand](qa/benchmark-workspaces-repeat-before.json)
aus der lokalen Entwicklung unmittelbar vor der Optimierung des
Manifestlesens. Gegenstand des Vergleichs ist die begrenzte parallele
Erfassung der Workspace-Dateien. Der [aktuelle Stand](qa/benchmark-workspaces-repeat-after.json)
enthält zusätzlich die nachfolgenden Korrekturen. Die acht
Ergebnisprüfsummen blieben gleich. Mit `resolve` ist hier nur die
Auflösung über die Bibliothek gemeint.

| Aufgabe | Vorher in ms | Neu in ms | RSS vorher in MiB | RSS neu in MiB |
| --- | ---: | ---: | ---: | ---: |
| `npm/resolve` | 9,46 | 8,99 | 82,50 | 82,47 |
| `npm/analyze-build` | 141,24 | 92,74 | 112,20 | 113,69 |
| `pnpm/resolve` | 62,83 | 34,75 | 93,84 | 93,86 |
| `pnpm/analyze-build` | 157,40 | 108,60 | 113,22 | 115,70 |
| `yarn-classic/resolve` | 56,67 | 30,26 | 82,94 | 84,33 |
| `yarn-classic/analyze-build` | 156,71 | 105,53 | 113,41 | 113,53 |
| `yarn-berry/resolve` | 62,12 | 34,58 | 91,39 | 91,50 |
| `yarn-berry/analyze-build` | 158,09 | 102,96 | 112,73 | 114,86 |

### Reproduktion

Die [Entwicklungsanleitung](../CONTRIBUTING.md) beschreibt Aufbau und
Versionsvergleich. Zuerst Cradle und die festgelegten Laborabhängigkeiten
installieren und das aktuelle Paket bauen. Für den Paarversuch muss ein
vertrauenswürdig installiertes `cradle-cli@1.1.0` mit seinen eigenen
Abhängigkeiten vorliegen. Das Programm kontrolliert die beiden geladenen
Release-Dateien vor dem Import. Die Bundler laufen auf den erzeugten
Testprojekten. Das Analyseprogramm führt deren Code nicht aus.

```sh
npm run build
npm --prefix research/lab ci --ignore-scripts
node research/lab/compatibility.mjs /path/to/node_modules/cradle-cli/dist
node research/lab/study.mjs development
node research/lab/verify.mjs development
node research/lab/study.mjs validation
node research/lab/verify.mjs validation
node research/lab/replication.mjs --regression
npm --prefix research/lab run recheck
```

Die Ergebnisse landen unter `research/lab/out`. Die archivierten
Eingaben bleiben unverändert. Ohne erneutes Bauen der Testprojekte
prüft `npm --prefix research/lab test` die Zählungen und die Zuordnung
der Messungen zu den Bibliotheken. Die Tabellen der drei Zeitreihen
lassen sich einzeln aus den gespeicherten Werten berechnen.

```sh
node scripts/benchmark.mjs --compare research/qa/benchmark-final-baseline.json research/qa/benchmark-final-current.json
node scripts/benchmark.mjs --compare research/qa/benchmark-spdx-baseline.json research/qa/benchmark-spdx-current.json
node scripts/benchmark.mjs --compare research/qa/benchmark-workspaces-repeat-before.json research/qa/benchmark-workspaces-repeat-after.json
```

Die JavaScript-Dateien der lokalen Zwischenstände sind über Prüfsummen
bezeichnet. Das Archiv enthält die Rohwerte und die Versuchsanleitung.
Ein Hash allein stellt den früheren lokalen Workspace-Zwischenstand
nicht wieder her.
