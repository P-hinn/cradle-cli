# Zusatzprüfung der Zuordnung zu einzelnen Ausgabedateien

## Vor dem ersten Lauf festgelegte Fragestellung

Stand 28.12.2026 (UTC). Kann eine richtige Zuordnung zum Gesamtbuild
eine falsche Zuordnung zu einer einzelnen Ausgabedatei verdecken?
Verringert die freiwillige Prüfung reiner ESM-Re-Exporte die Zahl
falscher Bestätigungen auch in zusätzlichen Projekten? Welche richtigen
Zuordnungen gehen dabei verloren?

Die nachfolgende Stichprobe wurde erst nach den Änderungen der Engine
festgelegt. Sie war kein Eingabedatensatz der bisherigen Entwicklung.
Die Auswahl berücksichtigt bekannte Fehlermechanismen. Dieselbe
Arbeitsgruppe entwarf die künstlichen Beispiele und die Auswertung.
Eine unabhängige externe Validierung oder eine für npm repräsentative
Stichprobe ist damit nicht gegeben.

## Festgelegter Ablauf

Die vier neuen [Projekte](lab/chunks.mjs) kombinieren jeweils mehrere
Mechanismen. Pro Projekt erzeugen Vite, esbuild, Rollup und Webpack
je einen lesbaren und einen minifizierten Build mit Source Maps.
Geplant sind 32 Builds. Es wird nur der selbst erzeugte Versuchsaufbau
gebaut. Die Ausgaben werden als Dateien gelesen und nicht ausgeführt.

| Projekt | Angelegte Besonderheiten |
|---|---|
| two-routes | Zwei dynamische Einstiege, gemeinsamer Import, externer Verweis und ungenutztes Paket |
| relay-chain | Mehrstufiger Re-Export einer CommonJS-Abhängigkeit, gemischter Einstieg in einem später geladenen Teil |
| workspace-layers | Workspace, verschachtelte Installation und ein ungenutzter Alias einer dritten Version |
| namespace-views | Namespace-Re-Export und separater Import mit anschließendem Export als Grenze der syntaktischen Regel |

Das bestehende [Marker-Orakel](lab/fixture.mjs) prüft zunächst den
gesamten ausgelieferten JavaScript-Code gegen die im Projekt vorgegebenen
Sollwerte. Anschließend wird die Zuordnung für jede Datei separat
aus ihren Markern ermittelt. Die Vereinigung muss dem Build-Sollwert
entsprechen. Bei Abweichungen bricht der Versuch ab. Fehlende Marker
in einer einzelnen Datei sind zulässig, etwa bei einem Einstieg mit
reinem Ladecode. Map-Dateien und Metadaten gehören nicht zum Orakel.
Ein Marker misst den Erhalt eines bestimmten Werts. Er beantwortet
keine Frage über alle denkbaren Bestandteile des erzeugten Codes.

Der [Messprozess](lab/chunk-worker.mjs) liest keinen Sollwert. Für
jede Kombination aus Build und Verfahren sind drei frische Prozesse
mit identischen Dateien vorgesehen. Der Analysehash, die Entscheidungen
und die Dateizuordnungen müssen innerhalb jeder Dreiergruppe übereinstimmen.
Für A bis D+ werden Analysehash und Build-Entscheidungen zusätzlich mit
dem Messprozess der ursprünglichen Studie auf denselben Eingaben verglichen.
D+ und R werden außerdem je einmal mit denselben Map-Bytes unter privaten
Pfaden und den ursprünglichen logischen Ausgabepfaden ausgeführt.
Hier müssen die Entscheidungen und Dateizuordnungen gleich bleiben.
Die Prüfläufe gehen nicht in die Laufzeitmessungen ein.

Die [Auswertung](lab/chunk-scores.mjs) übernimmt die Definitionen der
[Methodik](METHODOLOGY.md). A zählt alle aufgelösten Versionen im Projekt.
Es hat keine Dateizuordnung und wird dafür nicht bewertet. B verwendet
Build-Metadaten, C Source Maps und D beide Quellen. D+ ergänzt den
lokalen Dateivergleich, R zusätzlich die Prüfung reiner Re-Exporte.
Die Lieferentscheidung bleibt offen, wenn die Belege nicht ausreichen.
Ein Ausschluss wird in diesem offenen Versuchsaufbau nicht erwartet.

Gezählt wird je Build das Paar aus Paketname und Version, je Datei
zusätzlich die konkrete JavaScript-Datei. Ein Beitrag in zwei Dateien
zählt auf Dateiebene zweimal. Positive Vorhersagen umfassen reine
Build-Belege und bestätigte Vorkommen. Bestätigungen werden separat
gezählt. Eine falsch bezeichnete Version ist eine falsche positive
Vorhersage mit einem anderen Sollwert desselben Pakets in der jeweiligen
Einheit. Die Kennzahlen beruhen auf den über alle Einheiten summierten
Zählern. Die Varianten der vier Projekte sind voneinander abhängig.

Die Zeitmessung beginnt nach dem Laden des Messprogramms und umfasst
Lockdatei, Einlesen der jeweiligen Eingaben, Analyse und Dateizuordnung.
Die Spitzenbelegung RSS bezieht sich auf den ganzen Messprozess.
Der Bau des Projekts und die Bewertung durch das Orakel bleiben außerhalb
der Zeitmessung. Es gibt keine nachträgliche Auswahl günstiger Läufe.

## Prüfsummen vor dem ersten Lauf

Die Prüfsummen sind lokal dokumentiert. Sie bilden keinen extern
beglaubigten Zeitnachweis. Ein erneuter Aufruf von
`node research/lab/chunks.mjs --fingerprint` liest die aktuellen Dateien,
ohne ein Projekt zu bauen. Der Versuch erfasst untenstehende Werte
erneut am Anfang und Ende eines vollständigen Durchlaufs.

| Eingabe | SHA-256 |
|---|---|
| Projektdefinitionen | `487e47eac53dbd4881edcfec5778ca3dbd5ca95d1d790e04d5a204fea1c2ccc2` |
| Versuchsprogramm und Labor-Lockdatei | `283f397caac85edfccfd974d5266d1cb468a45cf138bdef9ceae30e0ec8523c1` |
| TypeScript-Quellen und Projekt-Lockdatei | `1bddc7ae5f57736d20f04a21643e10d4c4336afe1bc59a561de937e3bf42901c` |
| Engine gemäß ursprünglichem Protokoll | `5c0ed73ae942596fd1ffa0dd0b083b948a8e0b87699caca81a4e9fa4d863a8c9` |

## Wiederholung

Im Projektverzeichnis mit einer vom Labor unterstützten Node-Version
ausführen. Das Programm erzeugt temporäre Projekte unter
`research/lab/out/` und entfernt sie anschließend. Die Messdaten des
neuen Laufs verbleiben in `research/lab/out/chunks.json`.

```sh
npm ci --ignore-scripts
npm --prefix research/lab ci --ignore-scripts
npm run build
node research/lab/chunks.mjs --fingerprint
node research/lab/chunks.mjs
```

## Messung vom 28.12.2026 (UTC)

Der [erste Lauf](qa/chunks.json) enthält alle 32 geplanten Builds,
82 JavaScript-Dateien und 168 Paketkandidaten über alle Builds.
In zwölf Dateien fand sich kein Marker. Die 96 enthaltenen
Paketinstanzen ergaben auf Dateiebene 98 Treffer im Orakel. Der
Unterschied entsteht, wenn ein Wert in mehreren Dateien steckt.

In der Tabelle bezeichnet N die Zahl der Einheiten und K die Zahl
der geprüften Kandidaten in diesen Einheiten. TP, FP und FN sind
richtige positive, falsche positive und übersehene Vorhersagen.
P steht für Precision, Rec für Recall und V für Versionsfehler.
„Bestätigt“ umfasst auch die in „Davon falsch“ ausgewiesene Teilmenge.
„Ungeklärt“ bezieht sich auf die Lieferentscheidung. Ein reiner
Build-Beleg kann als positive Vorhersage zählen und dennoch für eine
Lieferentscheidung nicht ausreichen.

| Ebene | Methode | N | K | TP | FP | FN | P | Rec | F1 | V | Bestätigt | Davon falsch | Ungeklärt |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Build | A | 32 | 168 | 96 | 72 | 0 | 0,5714 | 1,0000 | 0,7273 | 8 | 0 | 0 | 168 |
| Build | B | 32 | 168 | 72 | 6 | 24 | 0,9231 | 0,7500 | 0,8276 | 0 | 0 | 0 | 168 |
| Build | C | 32 | 168 | 90 | 4 | 6 | 0,9574 | 0,9375 | 0,9474 | 0 | 94 | 4 | 74 |
| Build | D | 32 | 168 | 91 | 6 | 5 | 0,9381 | 0,9479 | 0,9430 | 0 | 94 | 4 | 74 |
| Build | D+ | 32 | 168 | 91 | 6 | 5 | 0,9381 | 0,9479 | 0,9430 | 0 | 94 | 4 | 74 |
| Build | R | 32 | 168 | 91 | 6 | 5 | 0,9381 | 0,9479 | 0,9430 | 0 | 92 | 2 | 76 |
| Datei | B | 82 | 428 | 74 | 6 | 24 | 0,9250 | 0,7551 | 0,8315 | 0 | 0 | 0 | 428 |
| Datei | C | 82 | 428 | 92 | 4 | 6 | 0,9583 | 0,9388 | 0,9485 | 0 | 96 | 4 | 332 |
| Datei | D | 82 | 428 | 93 | 6 | 5 | 0,9394 | 0,9490 | 0,9442 | 0 | 96 | 4 | 332 |
| Datei | D+ | 82 | 428 | 93 | 6 | 5 | 0,9394 | 0,9490 | 0,9442 | 0 | 96 | 4 | 332 |
| Datei | R | 82 | 428 | 93 | 6 | 5 | 0,9394 | 0,9490 | 0,9442 | 0 | 94 | 2 | 334 |

Keine der falschen Dateizuordnungen betraf einen Marker, der in
einer anderen Datei desselben Builds nachgewiesen wurde. In dieser
Stichprobe zeigte sich also kein fälschlicher Übertrag zwischen
Dateien. In der kombinierten Variante fehlten fünf positive
Vorhersagen. Die Map-Auswertung allein hatte einen höheren F1-Wert
und weniger falsche positive Vorhersagen als die kombinierte Variante.
Der lokale Vergleich änderte hier keine Entscheidung.

Alle vier falschen Bestätigungen von D+ betrafen esbuild, jeweils
mit und ohne Minifizierung. Zwei entfielen auf `@gallery/paint`,
zwei auf `catalog-adapter`. Bei der ersten Fassung von R blieben
nur die zwei für `catalog-adapter` übrig. Damit sank die Anzahl
falscher Bestätigungen und zwei weitere Zuordnungen blieben ungeklärt.
Die positive Vorhersage aufgrund der Metadaten blieb in beiden Fällen
bestehen. Entsprechend änderte sich der F1-Wert nicht.
Webpack meldete ebenfalls in beiden Varianten einen Build-Beitrag
für `catalog-adapter`, jedoch keine Bestätigung.

### Messumgebung und Wiederholbarkeit

Die folgende Tabelle zeigt die 576 Messprozesse des ersten Laufs
auf macOS mit Node 26.15.1. Die 160 Abgleiche mit dem bisherigen
Messprozess und die 64 zusätzlichen Prüfungen mit getrennten Maps
sind in den Zeitwerten nicht enthalten.

| Verfahren | Messungen | Median in ms | 95. Perzentil in ms | Höchste RSS in MiB |
|---|---:|---:|---:|---:|
| A | 96 | 4,91 | 5,82 | 74,59 |
| B | 96 | 6,05 | 7,29 | 74,75 |
| C | 96 | 6,45 | 7,52 | 74,91 |
| D | 96 | 6,91 | 8,02 | 74,91 |
| D+ | 96 | 7,47 | 9,16 | 75,17 |
| R | 96 | 7,79 | 9,08 | 75,20 |

Alle 192 Dreiergruppen lieferten jeweils identische Analysehashes,
Build-Entscheidungen und Dateizuordnungen. Ein neuer Build auf
macOS und ein Durchlauf unter Debian mit Node 22.23.2 ergaben ebenfalls
dieselben Entscheidungen. Beim Plattformvergleich wurden die Dateien
je Build nach der Kombination aus Markern und Zuordnungen gruppiert.
Dabei bleiben Mehrfachvorkommen erhalten. Dateinamen und Datei-Hashes
konnten abweichen. Ein solcher Vergleich belegt keine Bytegleichheit
der unabhängig erzeugten Ausgaben.

Im Messprotokoll bezeichnet jede Zahl in einer Entscheidung einen
nullbasierten Index in `candidates` desselben Builds. `files` enthält
Dateiname, SHA-256 und Sollwerte. `chunks` folgt dieser Reihenfolge.
Das erste Feld jedes Paars enthält alle positiven Vorhersagen, das
zweite alle Bestätigungen. `samples` enthält Laufzeit in Millisekunden
und Spitzenbelegung in KiB. Der Test `npm --prefix research/lab test`
berechnet die Tabellen aus den gespeicherten Beobachtungen erneut.

## Nachtest nach Kenntnis der Ergebnisse

Der erste Lauf zeigte einen konkreten Grenzfall. Bei
`import item from "catalog-source"; export {item as value};` konnte
die [erste Erkennungsregel](qa/chunks-first-rule.txt) den eingebetteten
Text nicht als Weiterleitung einordnen. Das Modul lieferte keinen
eigenen Marker. esbuild ordnete ihm dennoch Positionen und einen
positiven Beitrag zu. Die erweiterte Prüfung akzeptiert einen
separaten benannten Export, wenn alle importierten Bindungen
weitergereicht werden und alle lokalen Exportnamen auf Imports
zurückgehen. Die [Tests](../test/build/reexports.test.ts) enthalten
auch ungenutzte Imports, eigene Berechnungen und unbekannte Namen.

Der [Nachtest](qa/chunks-retest.json) wurde mit denselben Projekten
und demselben Versuchsprogramm durchgeführt. Er ist eine Gegenprobe
an bekannten Daten. Nur die beiden esbuild-Fälle von `namespace-views`
änderten ihre Zuordnung, jeweils bei R. Das Paket `catalog-adapter`
blieb als Build-Beitrag erfasst. Eine Bestätigung entfiel. Die
Sollwerte und die Vorhersagen für alle anderen Verfahren blieben
gleich. Ein besserer F1-Wert lässt sich daraus nicht ableiten.

| Ebene | Methode | N | K | TP | FP | FN | P | Rec | F1 | V | Bestätigt | Davon falsch | Ungeklärt |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Build | R nach Änderung | 32 | 168 | 91 | 6 | 5 | 0,9381 | 0,9479 | 0,9430 | 0 | 90 | 0 | 78 |
| Datei | R nach Änderung | 82 | 428 | 93 | 6 | 5 | 0,9394 | 0,9490 | 0,9442 | 0 | 92 | 0 | 336 |

Damit blieben auf Dateiebene 92 richtige Bestätigungen bei 98
Datei-Paket-Paaren mit Marker. Die sechs falschen positiven
Vorhersagen aufgrund der Build-Metadaten bestehen fort.
Die Aussagekraft hängt weiterhin von korrekten eingebetteten
Quelltexten ab. Die [Gegenprobe mit einer veralteten Map](QA_PRUEFUNG.md)
zeigt, wie eine richtige Bestätigung verloren gehen kann.

Der Stand des Nachtests enthält die geänderte Regel. Für den
ersten Lauf in einer **separaten, entbehrlichen Arbeitskopie** vor dem
Bauen `research/qa/chunks-first-rule.txt` anstelle von
`src/core/build/reexports.ts` verwenden. Der Unterschied betrifft
genau diese Quelldatei. Die Prüfsummen vor dem Lauf erlauben die
Kontrolle beider Stände, solange die übrigen Quellen und Lockdateien
unverändert sind. Spätere Änderungen, etwa an den
[Binärressourcen](QA_KONTROLLEN.md), verändern die Prüfsummen beider
Varianten. Ein Vergleich mit solchen Quellen ist eine
Regressionsprüfung. Die Zeitwerte sind keine Reproduktionsbedingung.

Bei der Wiederherstellung in einer separaten Kopie fehlten zunächst
Dateien, die der Versionsabgleich des Build-Skripts liest. Nach dem
Ergänzen der Projektdokumentation und der Beispielkonfigurationen
stimmten beide Quellprüfsummen mit dem ersten Stand überein.
Der erneute Lauf reproduzierte dessen Zuordnungen. Auch der Nachtest
mit der neuen Regel wurde unter Debian mit Node 22.23.2 wiederholt.
Der Vergleich nach Sollwerten und Entscheidungen je Datei ergab
keine Abweichung vom macOS-Nachtest.
