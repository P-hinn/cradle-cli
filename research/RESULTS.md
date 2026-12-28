# Messergebnisse vom 27.12.2026

**Die Kombination ergänzt lückenhafte Quellen, übernimmt aber auch deren
Fehler.** Bei 36 unveränderten Validierungsbuilds erreicht D einen F1-Wert
von 0,9400. Einschließlich 64 kontrollierter Varianten mit weggelassenen
oder veränderten Angaben beträgt der Wert 0,8364. Die engere Aussage
„im Artefakt bestätigt“ trifft D über alle
100 Fälle für 273 Paketversion-Vorkommen. 262 davon stimmen mit dem
vorab festgelegten Orakel überein. Das ist eine kleinere, andere
Aussagemenge als die 330 positiven Vorhersagen des Verfahrens.

Die [Methodik](METHODOLOGY.md) erklärt Zähleinheit und Ablationen.
Alle Zahlen sind Mikroaggregate. Dieselbe Paketversion in zwei Varianten
zählt zweimal. Die drei Prozesswiederholungen zählen pro Fall nur einmal.
Es wurden keine Fälle wegen schlechter Werte aus der Auswertung entfernt.
Die Testprojekte sind synthetisch und die Varianten teilen Ausgangsdateien.

## Entwicklungsdaten

44 Fälle mit zusammen 396 Kandidaten und 220 positiven Sollwerten.
[Rohwerte](data/development.csv) und [Entscheidungen](data/development.json).

| Methode | TP | FP | FN | Precision | Recall | F1 | Ungeklärt | Versionsfehler |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A Lockfile | 220 | 176 | 0 | 0,5556 | 1,0000 | 0,7143 | 0,00 % | 0 |
| B Metadaten | 93 | 0 | 127 | 1,0000 | 0,4227 | 0,5942 | 76,52 % | 0 |
| C Source Maps | 127 | 0 | 93 | 1,0000 | 0,5773 | 0,7320 | 67,93 % | 0 |
| D Kombination | 153 | 0 | 67 | 1,0000 | 0,6955 | 0,8204 | 61,36 % | 0 |
| D+ mit lokalem Abgleich | 155 | 0 | 65 | 1,0000 | 0,7045 | 0,8267 | 60,86 % | 0 |

Im Entwicklungsprojekt sind beide Versionen des mehrfach installierten
Pakets tatsächlich enthalten. Eine falsche Zuordnung zu einem einzelnen
Chunk kann daher im Mengenvergleich unsichtbar bleiben. Die Validierung
enthält bewusst auch den Fall mit nur einer ausgelieferten Version.

## Validierungsdaten

100 Fälle mit zusammen 772 Kandidaten und 428 positiven Sollwerten.
[Rohwerte](data/validation.csv), [Paketmengen und Baupaare](data/validation.json),
[Einzelbelege](data/traces.json) und [Festschreibung](data/protocol.json).

| Methode | TP | FP | FN | Precision | Recall | F1 | Ungeklärt | Versionsfehler |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 428 | 344 | 0 | 0,5544 | 1,0000 | 0,7133 | 0,00 % | 44 |
| B | 184 | 5 | 244 | 0,9735 | 0,4299 | 0,5964 | 75,52 % | 0 |
| C | 271 | 12 | 157 | 0,9576 | 0,6332 | 0,7623 | 63,34 % | 8 |
| D | 317 | 13 | 111 | 0,9606 | 0,7407 | 0,8364 | 57,25 % | 7 |
| D+ | 322 | 6 | 106 | 0,9817 | 0,7523 | 0,8519 | 57,51 % | 0 |

A sagt jede aufgelöste Version voraus. Weil die Sollmenge im Versuch
eine Teilmenge dieser Kandidaten ist, erreicht A konstruktionsbedingt
vollen Recall. Die 44 Versionsfehler sind zusätzliche mitgezählte
Versionen. Ungeklärt bezeichnet hier die Enthaltung des Klassifikators.
Die Produktausgabe verlangt für die Auslieferung einen stärkeren Nachweis.

| Verfahren | `ARTIFACT_CONFIRMED` | Davon laut Orakel falsch | `delivery=unknown` | Mit Konflikt |
| --- | ---: | ---: | ---: | ---: |
| A | 0 | 0 | 772 (100,00 %) | 0 |
| B | 0 | 0 | 772 (100,00 %) | 9 |
| C | 283 | 12 | 489 (63,34 %) | 0 |
| D | 273 | 11 | 499 (64,64 %) | 13 |
| D+ | 271 | 4 | 501 (64,90 %) | 20 |

Im offenen Standardmodus wurde keine Paketversion ausgeschlossen.
Der Zusatzlauf mit zugesicherter Vollständigkeit umfasste 24 Fälle und
184 Kandidaten. In zwölf Fällen akzeptierte die Engine den geschlossenen
Umfang. Acht externe Paketvorkommen erhielten `EXCLUDED`. Davon war
keines laut Orakel positiv. Bei Vite und den hier vorliegenden
Webpack-Statistiken blieb die Auswertung offen. Aus acht Beobachtungen
folgt keine allgemeine Fehlerrate für Ausschlüsse.

### Was hilft bei welchen Eingangsdaten?

| Validierungsgruppe | Fälle | F1 A | F1 B | F1 C | F1 D | F1 D+ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Originalbuilds | 36 | 0,7222 | 0,8478 | 0,7846 | 0,9400 | 0,9400 |
| Kontrollierte Änderungen | 64 | 0,7083 | 0,3930 | 0,7494 | 0,7686 | 0,7939 |
| Minifiziert mit Maps | 12 | 0,7222 | 0,8478 | 0,9709 | 0,9709 | 0,9709 |
| Ohne Minifizierung | 12 | 0,7222 | 0,8478 | 0,9905 | 0,9905 | 0,9905 |
| Minifiziert ohne Maps | 12 | 0,7222 | 0,8478 | 0,0000 | 0,8478 | 0,8478 |
| Komplementäre Lücken | 12 | 0,7222 | 0,3939 | 0,6494 | 0,8352 | 0,8352 |
| Widerspruch zum aktiven Modul | 12 | 0,7222 | 0,7229 | 0,9709 | 0,8352 | 0,8352 |
| JS ohne beide Kanäle | 12 | 0,7222 | 0,0000 | 0,0000 | 0,0000 | 0,0000 |

Die beiden ersten Zeilen sind Gruppen, die folgenden Zeilen ausgewählte
Teilmengen. Bei null Vorhersagen und vorhandenen Sollwerten ist die
Precision undefiniert und F1 null. Der Fall komplementärer Lücken zeigt
einen messbaren Nutzen der Verknüpfung. B findet 13 von 52 Beiträgen,
C findet 25, D findet 38. Bei widersprüchlichen Daten nimmt D zwölf
ansonsten positive Zuordnungen zurück. Hier schneidet C besser ab.
Die Erwartung einer strikten Verbesserung in jedem Szenario ist widerlegt.

| D auf Originalbuilds | TP | FP | FN | F1 | Bestätigt | Davon falsch |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Vite | 24 | 0 | 15 | 0,7619 | 24 | 0 |
| esbuild | 39 | 3 | 0 | 0,9630 | 28 | 2 |
| Rollup | 39 | 0 | 0 | 1,0000 | 26 | 0 |
| Webpack | 39 | 0 | 0 | 1,0000 | 26 | 0 |

Je Bundler wurden neun Originalfälle betrachtet. Alle 15 übersehenen
positiven Beiträge in dieser Gruppe betrafen Vite. Ohne Maps fehlten
13 Nachweise, mit minifizierten Maps zwei. Die betroffenen Werte in
`@isolated/real` und `dev-shipped` waren im JS enthalten. Ein Verzeichnis
von Einstiegen und Chunks konnte die fehlenden Positionen nicht ersetzen.

### Fehler nach Version und Modul

- Beim Verkürzen des Pfads von `@isolated/shared@3.8.2` auf die Installation
  von `1.4.0` lagen acht gezielt verfälschte Fälle vor. C akzeptierte die
  falsche Version achtmal, D siebenmal. Bei Webpack widersprach die
  explizite Verwerfung der alten Version dem Map-Eintrag. Der optionale
  Bytevergleich in D+ erkannte die abweichenden Quellen in dieser Stichprobe.
  Er nimmt die strittige Zuordnung zurück. Eine richtige Ersatzzuordnung
  ist damit nicht automatisch möglich.
- Bei mehrdeutigem virtuellem Pfad ohne Metadaten erkannte D 11 von 16
  Sollwerten, D+ 15 von 16. Mit ergänzenden Metadaten lagen die Werte
  bei 14 und 15. In diesen Fällen unterschieden sich die Quelldateien
  der zwei Versionen. Bei identischen Dateien entfällt diese Hilfe.
- Die übrigen sechs falschen Vorhersagen von D und D+ betrafen denselben
  Re-Export `facade-bridge@2.5.0` in esbuild. Vier davon erreichten eine
  Bestätigung. Im lesbaren JS steht an dieser Stelle eine Konvertierung
  von CommonJS zu ESM durch `__toESM`. Das Metafile ordnet dem Modul
  64 Bytes zu, die Map zwei Positionen. Mit Minifizierung sind es 15 Bytes
  und drei Positionen. Das vorab definierte Orakel bewertet den Verbleib
  eines eigenen Werts. Der Re-Export enthält keinen solchen Wert.
  Die Messung zählt daher einen Fehler, obwohl die Werkzeuge einen realen
  Adaptercode der Modulgrenze zurechnen. Die Sollwerte wurden beibehalten.
- Die vier falschen Bestätigungen sind wiederholte Sichten auf diesen
  Mechanismus. Sie belegen keine vier unabhängigen Fehlerursachen.
  Der Vergleich liefert damit auch ein Gegenbeispiel zur Annahme,
  zwei übereinstimmende Quellen seien unabhängige Bestätigungen.

## Messkosten und Reproduzierbarkeit

Alle Werte beziehen sich auf die in der [Methodik](METHODOLOGY.md)
abgegrenzte Zeit einschließlich Lesen, ohne Node-Start, Build oder Bericht.
RSS bezeichnet die höchste bis Messende beobachtete resident belegte
Speichermenge des gesamten Prozesses. Die letzte Spalte ist das Maximum
unter diesen Prozesswerten.

| Satz | Methode | Messungen | Median ms | P95 ms | Median RSS MiB | Max. RSS MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Entwicklung | A | 132 | 4,69 | 5,35 | 72,89 | 73,77 |
| Entwicklung | B | 132 | 5,60 | 6,60 | 73,05 | 73,92 |
| Entwicklung | C | 132 | 6,08 | 7,04 | 73,09 | 74,06 |
| Entwicklung | D | 132 | 6,48 | 7,66 | 73,23 | 74,27 |
| Entwicklung | D+ | 132 | 7,27 | 8,49 | 73,58 | 74,45 |
| Validierung | A | 300 | 4,69 | 5,34 | 72,78 | 73,70 |
| Validierung | B | 300 | 5,65 | 6,55 | 72,94 | 74,02 |
| Validierung | C | 300 | 6,07 | 7,02 | 73,02 | 74,20 |
| Validierung | D | 300 | 6,49 | 7,56 | 73,20 | 74,09 |
| Validierung | D+ | 300 | 7,08 | 8,38 | 73,47 | 74,52 |

Hinzu kommen 24 Messungen bei zugesicherter Vollständigkeit in der
Entwicklung und 72 in der Validierung. Die beiden CSV-Dateien umfassen
damit 684 bzw. 1.572 Messungen. Bei unveränderten Eingaben waren die
Hashes aller drei Analysen in 228 von 228 beziehungsweise 524 von 524
Gruppen identisch. Bei erneutem Build in einem zweiten Verzeichnis
ergab sich ein anderes Bild.

| Vergleich zweier Builds | Entwicklung | Validierung |
| --- | ---: | ---: |
| Identische JS-Pfade und Bytes | 9/12 | 27/36 |
| Identische JS-Inhalte ohne abschließenden Map-Verweis und ohne Pfadnamen | 11/12 | 31/36 |
| Identische Map-Mengen einschließlich leerer Mengen | 10/12 | 30/36 |
| Identische exportierte Metadaten | 9/12 | 23/36 |
| Identische Paketentscheidungen bei jeder Methode A bis D+ | 12/12 | 36/36 |

Abweichende Vite-Pfade, eine virtuelle Rollup-Modulkennung mit
eingebettetem Arbeitsverzeichnis und wechselnde Webpack-Importeure
sind im [Protokoll](EXPERIMENT_LOG.md) beschrieben. Die zweite Zeile ist
eine Diagnose. Für die spätere Integritätsprüfung gelten immer die
unveränderten Dateien einschließlich ihrer Pfade.

### Wiederholung in getrennten Arbeitsverzeichnissen

Die Primärmessung verwendete Node 26.15.1 auf macOS. Zwei Wiederholungen
auf demselben System mit [Node 22.24.0](data/replication-node22.json) und
[Node 24.24.0](data/replication-node24.json) ergaben die gleichen
Übereinstimmungszahlen. Das [Debian-System mit Node 22.23.2](data/replication-linux-node22.json)
lief in einem lokalen Container. Bei Node 24 und bei Debian war der
optionale XML-Zweig im Labor bereits aktualisiert. Der Vergleich variiert
mehrere Bedingungen und isoliert keinen kausalen Effekt der Node-Version.

| Übereinstimmung pro Wiederholung | Entwicklung, alle drei Läufe | Validierung, je macOS-Lauf | Validierung, Debian |
| --- | ---: | ---: | ---: |
| Eingabehash je Fall | 44/44 | 93/100 | 94/100 |
| Alle drei Hashes des vollständigen Ergebnisses je Gruppe | 228/228 | 500/524 | 504/524 |
| Entscheidungsmenge je Fall und Verfahren | 228/228 | 524/524 | 524/524 |
| In sich stabile Dreiergruppen innerhalb der Wiederholung | 228/228 | 524/524 | 524/524 |

Alle geänderten Ergebnisprüfsummen betrafen Fälle mit abweichenden
Eingabeprüfsummen. Dies betraf Rollup bei `validation-interop` und
Webpack bei `validation-workspaces`. Die Verzeichnisse und Werkzeuge
können sich auf die Reproduzierbarkeit der Dateien auswirken.

### Ergänzender Größenversuch

[Messdaten](data/scale.json) für synthetische, flache esbuild-Projekte.
Drei Prozessläufe pro Zelle. Angegeben sind Median in ms und Median
des Prozesshöchstwertes in MiB. Bei 2.048 Kandidaten hatte das Lockfile
568.355 Byte, das Metafile 729.488 Byte, die Map 336.238 Byte und das JS
62.920 Byte. Die Modulzahl ersetzt keine Messung großer Einzeldateien.

| Kandidaten | Soll | A ms / MiB | B ms / MiB | C ms / MiB | D ms / MiB |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 64 | 48 | 6,50 / 73,33 | 8,16 / 74,58 | 8,22 / 74,88 | 9,21 / 74,94 |
| 512 | 384 | 13,95 / 81,44 | 21,05 / 82,94 | 18,87 / 82,41 | 22,30 / 83,48 |
| 2.048 | 1.536 | 39,93 / 108,39 | 52,97 / 108,39 | 54,36 / 120,72 | 62,83 / 111,58 |

B, C und D trafen in diesen einfachen Fällen die vollständige Sollmenge.
A nahm zusätzlich das ungenutzte Viertel auf. Alle zwölf Dreiergruppen
waren inhaltlich stabil. Die drei Größenpunkte begründen kein allgemeines
Komplexitätsmodell.

## Vergleich der Referenzwerkzeuge

Nur der minifizierte Webpack-Build mit Maps je Projekt wird herangezogen.
Die Vergleichswerkzeuge erhalten die jeweils angegebene Sicht. Wahrheit
für die Spalten ist der Verbleib der eigenen Testwerte im JS. Bei einem
Inventarwerkzeug ist ein zusätzlicher Eintrag damit ein FP relativ zu
dieser Frage, kein Nachweis einer fehlerhaften Paketauflösung.
[Entwicklungsdaten](data/development-references.json) und
[Validierungsdaten](data/validation-references.json) halten die Einzelmengen,
Werkzeugversionen und Nutzlastprüfsummen fest.

| Werkzeug | Eingabe | Entwicklung TP / FP / FN | Validierung TP / FP / FN |
| --- | --- | ---: | ---: |
| CycloneDX Webpack Plugin 5.3.3 | Kompilierung | 5 / 2 / 0 | 13 / 3 / 0 |
| Cradle B | Statistik und Ausgabebindung | 5 / 0 / 0 | 13 / 0 / 0 |
| Cradle D | Statistik, Dateien und Maps | 5 / 0 / 0 | 13 / 0 / 0 |
| Syft 1.58.0 | Manifest und Lockfile | 5 / 4 / 0 | 13 / 10 / 0 |
| cdxgen 12.9.3 | Manifest und Lockfile | 5 / 4 / 0 | 13 / 10 / 0 |
| Cradle A | Manifest und Lockfile | 5 / 4 / 0 | 13 / 10 / 0 |
| Syft 1.58.0 | Nur emittierte JS-Dateien | 0 / 0 / 5 | 0 / 0 / 13 |
| cdxgen 12.9.3 | Nur emittierte JS-Dateien | 0 / 0 / 5 | 0 / 0 / 13 |

Für das Plugin waren die zusätzlichen Validierungsidentitäten
`@isolated/shared@1.4.0`, `relink@0.3.4` und `facade-bridge@2.5.0`.
Die JS-Ausgaben mit und ohne Plugin sowie die Nutzlasthashes der
Hauptmessung stimmten pro Projekt überein. Cradle B und D erhalten bei
dieser Auswertung Informationen, die einer Untersuchung der JS-Dateien
allein fehlen. In der eigenen Kontrolle ohne Maps und ohne Build-Daten
machte auch D keine positive Aussage. Die Tabelle erlaubt keine allgemeine
Rangfolge der Werkzeuge.

## Zwei ergänzende Gegenproben

Die [Zusatzdaten](data/controls.json) sind von den 100 Validierungsfällen
getrennt. Alle vier Bundler ergaben bei den folgenden Bedingungen dasselbe
Muster. Für die Zuordnung war jeweils eine Version von `@control/paired`
gesucht. Die verschachtelte Installation 2.0.0 lieferte den Ausgabewert.
Beim Wechsel nur der Hauptinstallation blieb er gleich, beim Wechsel
nur der verschachtelten Datei änderte er sich. Das prüft die Erwartung
auch für zwei Installationen mit identischen Modulbytes.

| Moduldateien | Pfad in der Map | D bestätigt | D+ bestätigt |
| --- | --- | --- | --- |
| Verschieden | Unverändert | 2.0.0 | 2.0.0 |
| Verschieden | Mehrdeutig | Keine Version | 2.0.0 |
| Verschieden | Fälschlich Hauptinstallation | 1.0.0 | Keine Version, Konflikt |
| Gleich | Unverändert | 2.0.0 | 2.0.0 |
| Gleich | Mehrdeutig | Keine Version | Keine Version |
| Gleich | Fälschlich Hauptinstallation | 1.0.0 | 1.0.0 |

Damit sind auch für D+ falsche Versionsbestätigungen belegt. Die null
Versionsfehler im Hauptversuch hängen von dessen Eingaben ab. Keiner
der unentschiedenen Fälle wurde als Ausschluss gewertet.

Beim Vertauschen der JS-Nutzlast blieben die Längen von 103 Byte (Vite),
95 Byte (esbuild), 97 Byte (Rollup) und 117 Byte (Webpack) erhalten.
Der Referenzbuild mit `control-b` wurde in allen vier Fällen korrekt
zugeordnet. Unter dem alten Pfad mit dem alten Map-Verweis und den
alten Herkunftsdaten wurde die veränderte Nutzlast viermal fälschlich
`control-a` zugeschrieben. Die Integritätsprüfung gegen die vorherige
Aufnahme meldete in allen vier Fällen die abweichende JS-Datei. Diese
Prüfung setzt eine vertrauenswürdige vorherige Aufnahme voraus.

## Prüfung der Produktausgaben

Für alle 48 neu erzeugten Originalfälle einschließlich Entwicklung
stimmten die von der CLI vorhergesagten und bestätigten Paketmengen mit
D überein. Pro Fall entstanden zwei aufgelöste und zwei auf bestätigte
Vorkommen beschränkte CycloneDX-Dokumente, jeweils eine Fassung 1.6
und 1.7. Zu beiden Durchläufen gehörten auch jeweils zwei Ausgaben in
SPDX 2.3. Alle 384 [Dokumentprüfungen](data/integration.json) bestanden
die lokalen Schemata. Die erneute Einlesung lieferte je nach Sicht die
ursprüngliche Kandidatenmenge oder die Menge der bestätigten Versionen.
Dabei handelt es sich um eine Prüfung der Darstellung und Übertragung.
Inhaltlich falsche, aber korrekt übertragene Zuordnungen bleiben möglich.

## Antworten auf die Forschungsfragen

1. Im Validierungssatz steigt die Precision von A zu D von 0,5544 auf
   0,9606. Der Recall fällt von 1,0000 auf 0,7407.
2. D erreicht über alle Fälle den höheren F1-Wert als B und C. Es gibt
   Gleichstände und ein klares Gegenbeispiel bei absichtlichem Widerspruch.
3. Ein zusätzlicher lokaler Bytevergleich hat im Test Versionsfehler
   abgefangen. Ein Anstieg der Enthaltungen von D zu D+ bleibt sichtbar.
4. Eine Invarianz unter Optimierung und Bundlerwechsel ist durch die
   fehlenden Map-Positionen und die CommonJS-Konvertierung widerlegt.
5. Die Medianzeit von D in der Validierung lag bei 6,49 ms gegenüber
   4,69 ms für A. Trotz gleicher Paketentscheidungen bei neuem Build
   variierten Eingabehashes. Weitere Einordnung unter
   [Grenzen und offenen Fragen](LIMITATIONS.md).

## Spätere Kontrolle mit drei Paketversionen

Der [Versuch E20](QA_VERSIONEN.md) zeigt, dass mehrere passende
Quellen eine andere Version widerlegen können, ohne die richtige
Version zu bestimmen. In der konstruierten Reihe blieben nach der
Korrektur 64 richtige und 64 falsche Bestätigungen. Mit der optionalen
Prüfung blieben 24 richtige und 24 falsche Bestätigungen. Bei
unveränderten Build-Metadaten fiel die Zahl der falschen Bestätigungen
von 14 auf 0, die Zahl der richtigen von 26 auf 24. Die wiederverwendeten
Fälle der Hauptstudie ergaben durch diese Option allein keine veränderte
Entscheidung. Die oben berichteten Messwerte der Hauptstudie bleiben
unverändert.
