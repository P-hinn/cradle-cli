# Methodik

## Vorab festgelegter Vergleich

Die Einheit der Bewertung ist eine eindeutige Kombination aus veröffentlichtem
npm-Namen und Version pro Versuch. Mehrere Chunks zählen einmal. Die Zuordnung
zu einzelnen physischen Kopien wird mit separaten Tests überprüft. Die vier
Verfahren teilen dieselbe Identitätsauflösung, damit die Ablation die Wirkung
des Herkunftskanals misst. Bei B und C darf das Lockfile Versionen auflösen,
aber allein keinen positiven Treffer liefern.

| Verfahren | Positive Vorhersage |
| --- | --- |
| A | Alle aufgelösten Paketversionen des Kandidatengraphen einschließlich Entwicklungsabhängigkeiten |
| B | Positiver Ausgabebeitrag laut Build-Metadaten |
| C | Zuordnung eines gültigen Map-Segments zu einer vorhandenen Ausgabeposition |
| D | Zusammengeführte positive Beiträge oder Artefaktnachweise, unter Berücksichtigung von Identitätsproblemen und Konflikten |

Ein positiver Build-Hinweis in B oder D ist für den Methodenvergleich eine
Vorhersage. Der strengere Produktstatus `ARTIFACT_CONFIRMED` ist getrennt
auszuweisen. Das Gleiche gilt für `EXCLUDED`. Entwicklungs- und
Validierungsdaten werden nicht zu einer einzigen Erfolgszahl zusammengefasst.

Das Testlabor erzeugt eigene Projekte mit kontrollierten Beiträgen. Pro
Paketversion gibt es ein eigenes, vorher bekanntes Textmerkmal. Es verbleibt
als beobachtbarer Wert in der Nutzlast, wenn der Beitrag gebraucht wird.
Das Orakel sucht ausschließlich in ausgelieferten Nutzdateien, getrennt von
der Analyse, niemals in Source Maps oder Statistiken. Keine Anpassung der
Zuordnungsregeln an Marker. Stimmt das Ergebnis nicht mit der beabsichtigten
Konstruktion überein, ist der Fall vor der Bewertung zu untersuchen.

## Messregeln

- TP, FP und FN sind die Größen von Schnittmenge, vorhergesagter Differenz
  und übersehener Differenz zur Referenz. Mikroaggregation summiert diese
  Zahlen innerhalb einer Gruppe, bevor Quotienten berechnet werden.
- Precision = TP / (TP + FP), Recall = TP / (TP + FN),
  F1 = 2 TP / (2 TP + FP + FN). Ein leerer Nenner bleibt undefiniert.
- Ungeklärt ist ein Kandidat ohne positive Vorhersage und ohne begründeten
  Ausschluss. Der Nenner ist die Zahl der geprüften Kandidaten. Eine
  Enthaltung bei vorhandenem Beitrag zählt weiterhin als FN.
- Eine falsche Versionszuordnung ist eine fälschlich positiv vorhergesagte
  Version eines Namens, von dem eine andere Version tatsächlich enthalten
  ist. Sie ist bereits in FP enthalten. Mehrfachinstallationen werden im
  Rohprotokoll nachprüfbar gehalten.
- Zeit und Speicher je Methode werden in getrennten Prozessen erhoben.
  Mehrfache Durchläufe und Vergleiche der normalisierten Ergebnisse trennen
  Messschwankungen von Änderungen der Zuordnungen. Erzeugung der Eingaben
  und Referenzwerkzeuge bekommen keine gemeinsamen Laufzeit-Rangplätze.

Die Messung betrifft die konstruierte Stichprobe. Sie erlaubt keine
Hochrechnung auf die Häufigkeit von Fehlern bei fremden Anwendungen.

## Konkretisierung nach den Entwicklungsversuchen

Die Festschreibung vor der Validierung steht in
[data/protocol.json](data/protocol.json). `engine` ist der SHA-256-Wert
einer sortierten Folge aus Pfad und Dateiprüfsumme der beteiligten
Analyse- und Auflösungsmodule einschließlich Root-Lockfile. Die Auswahl
steht in [protocol.mjs](lab/protocol.mjs). `protocol` bindet die Skripte
für Aufbau und Messung samt Labor-Lockfile. Die zwei Datensatzwerte binden
jeweils die JSON-Darstellung der Projektdefinitionen einschließlich
Sollwerten, Topologie und Quellvorlagen. Die Berechnung verwendet die
eingebaute SHA-256-Funktion von Node. Die Dateien werden lokal aufbewahrt.
Eine externe Beglaubigung erfolgte nicht.

**Entwicklung.** [development.mjs](lab/development.mjs) enthält einen
geteilten Einstieg, ein Paket, das nur weiterexportiert, zwei aktive
Versionen desselben Namens, einen npm-Alias, ungenutzten Code, ein externes
Paket und ein Entwicklungswerkzeug. Neun Identitäten, davon fünf mit
beabsichtigtem Beitrag.

**Getrennte Validierung.** [validation.mjs](lab/validation.mjs) enthält
ausschließlich andere Paketidentitäten. Die Fälle wurden vor dem ersten
Validierungslauf festgelegt. Sie dienten nicht zur Wahl der Entscheidungsregeln.

| Projekt | Kandidaten | Soll | Unterschied zum Entwicklungsprojekt |
| --- | ---: | ---: | --- |
| validation-nested | 8 | 4 | Nur die verschachtelte Version eines Pakets mit Namensraum wird gebraucht. Die Hauptinstallation ist ungenutzt. Alias, indirekter Export und dynamischer Import |
| validation-workspaces | 8 | 6 | Drei lokale Arbeitsbereiche mit Link-Einträgen, zwei verzögerte Importe mit gemeinsamem Modul, eine eingebettete Entwicklungsabhängigkeit |
| validation-interop | 7 | 3 | CommonJS mit `require`, ESM-Fassade, aus zwei Teilen benutzte Tabelle und externer Import |

Beide Datensätze teilen Generator, Orakel und Infrastruktur. Sie sind
getrennte Testprojekte desselben Untersuchungsaufbaus. Es fand keine
verblindete Begutachtung durch einen unabhängigen Dritten statt.

### Orakel

[fixture.mjs](lab/fixture.mjs) schreibt pro Projekt ein lokales
`package.json`, ein npm-Lockfile der Version 3 und die benötigten
Moduldateien. Es findet keine Installation der Testpakete aus einem
Paketregister statt. Der Marker beginnt mit `payload_` und enthält die
ersten 20 Hex-Zeichen des SHA-256-Werts von `name@version`. Die Prüfung
durchsucht nur die tatsächlich emittierten JS-Dateien einschließlich
Neben-Chunks. Maps, Kommentare aus externen Dateien, Statistiken und
Eigenschaften des Abhängigkeitsgraphen gehen nicht in das Orakel ein.
Ein reiner Re-Export hat keinen eigenen Marker. Das Orakel erfasst folglich
keine eventuellen Verpackungsreste dieses Moduls. Die vorab festgelegte
Menge wird vor der Bewertung für jeden Build und jede veränderte
Eingabesicht mit den Funden abgeglichen. Eine Differenz bricht den Lauf ab.

[worker.mjs](lab/worker.mjs) erhält ausschließlich das Projektverzeichnis,
den Methodenbezeichner und die Liste der Metadatendateien. Er importiert
weder Orakel noch Projektdefinitionen. Markerwerte sind kein Kriterium
der Analyse. Beim optionalen Inhaltsvergleich zählt nur die Gleichheit
ganzer Quelldateien. Für die Zählung fallen mehrere physische Kopien von
`name@version` in einer Ausgabe zusammen. Gleiche Namen bei verschiedenen
Versionen bleiben getrennt.

### Eingangsdaten und Varianten

[bundlers.mjs](lab/bundlers.mjs) erzeugt mit Vite, esbuild, Rollup und
Webpack je drei echte Builds sowie je einen erneuten Aufbau in einem
anderen Verzeichnis. Rollup verwendet den Node-Resolver, bei CommonJS
den CommonJS-Adapter und für die minifizierte Variante esbuild in
`renderChunk`. Das Rollup-JSON ist ein expliziter Export der Ausgabedaten
ohne Code. Die Webpack-Statistik enthält verschachtelte Module und
Chunk-Zuordnungen. Webpack-Pfade unter der Projektwurzel werden beim
Export relativiert. Bei Rollup werden nur Kennungen relativiert, die mit
diesem Pfad beginnen. In virtuellen Kennungen nach einem Nullzeichen kann
der absolute Pfad erhalten bleiben (E08). Das Vite-Manifest bleibt ein Einstiegs- und
Chunk-Verzeichnis. Die Verfahren sehen zum gleichen Projekt denselben
Kandidatengraphen. Es wird kein zusätzlicher Rollup-Export für Vite simuliert.

| Gruppe | Variante | Gezielte Änderung |
| --- | --- | --- |
| Original | `full` | Minifiziert mit Source Maps und bundlereigenen Metadaten |
| Original | `readable` | Minifizierung deaktiviert, Maps vorhanden |
| Original | `no-maps` | Eigener minifizierter Build ohne Erzeugung von Maps |
| Kontrolle | `maps-only` | Sicht auf `full` ohne Build-Metadaten |
| Kontrolle | `bare` | Sicht auf `no-maps` ohne Build-Metadaten |
| Kontrolle | `partial` | Map des Haupt-Chunks fehlt. Die Metadaten enthalten nur den Haupt-Chunk. JS bleibt unverändert |
| Kontrolle | `conflict` | Zusätzliches künstliches Metafile meldet für ein vorab festgelegtes aktives Modul im Haupt-Chunk null Bytes |
| Kontrolle | `ambiguous`, `ambiguous-maps` | Verschachtelten Modulpfad in der Map unter einem virtuellen Präfix verkürzen. Mit bzw. ohne Metadaten |
| Kontrolle | `flattened`, `flattened-maps` | Denselben Pfad auf den Pfad der Hauptinstallation umschreiben. Mit bzw. ohne Metadaten |

Die letzten vier Varianten gelten nur für Projekte mit verschachtelter
Zweitversion. Die Manipulation ändert keinen JS-Nutzinhalt. Das Feld
`edits` nennt die Zahl der ersetzten Pfade. Ausgeblendete Eingaben werden
dem Worker nicht als Metadaten übergeben. Er liest nur die für das jeweilige
Verfahren benötigten JS- und Map-Dateien. Die vier Produktbefehle müssen für
diese Ablation keine künstliche Beschränkung der Erkennung anbieten.

### Entscheidungsregeln und Zusatzläufe

Die Kandidaten werden inklusive Entwicklungsabhängigkeiten aufgelöst.
Eine deklarierte Kante oder ein gültiger Lockfile-Eintrag hat eine andere
Bedeutung als eine Auslieferungsentscheidung. `delivery` kann daher bei
`RESOLVED` und `BUILD_INCLUDED` den Wert `unknown` haben. Die Spalten
`open` und `deliveryUnknown` messen entsprechend unterschiedliche Größen.
A hat per Definition keine Enthaltungen, zugleich keinen direkten Nachweis.
B darf lokale Pfade und Größen zum Binden von Meldungen prüfen, liest aber
keine Map-Segmente. C berücksichtigt nur an eine existierende Datei
gebundene Map-Positionen. D kombiniert die Beobachtungen modul- und
dateibezogen. Eine unvollständige Installationsangabe in einer Map wird
durch genau einen passenden positiven Beitrag im selben Chunk und für
denselben vollständigen paketrelativen Modulpfad präzisiert. Andere
Chunks und nur übereinstimmende Basisnamen genügen nicht.

Zwei Zusatzläufe ergänzen die vier vorab festgelegten Methoden.

- **D+** entspricht D mit `--match-sources`. Für Mehrfachinstallationen
  vergleicht es optional die eingebettete Quelldatei mit den vollständigen
  lokalen Dateien unter kontrollierten npm-Installationspfaden. Eine
  eindeutige Übereinstimmung bei allen verfügbaren und im Manifest geprüften
  Kandidaten kann eine mehrdeutige Zuordnung präzisieren. Widerspricht
  sie dem expliziten Installationspfad, unterbleibt die strittige Zuordnung.
  Gleichheit des lokalen Inhalts belegt keine Paketversion außerhalb der
  Kandidatenmenge.
- **closed** wird nur bei `full` und `no-maps` gemessen. Der Aufrufer
  bezeichnet die Metadaten als vollständig. Die Analyse prüft zusätzlich
  die Abdeckung aller Ausgaben, bekannte Lücken und Widersprüche. Vite
  liefert allein keine abschließbare Modulliste. Ausbleibende Meldungen
  sind auch hier kein Ausschlussgrund. Die Spalte `wrongExcluded`
  zählt Ausschlüsse entgegen der Referenz.

Ein nicht zugeordneter Quellname, ein leeres Modul und eine externe
Kante erhalten unterschiedliche Evidenz. Betroffene Beobachtungen
bleiben bei Konflikten im Protokoll. Ein unabhängiger positiver Nachweis
in einem anderen Chunk bleibt verwertbar. Die Kennzahlen werten den
Endzustand aus. Sie summieren nicht die Zahl einzelner Beobachtungen.

### Messgrenzen und Wiederholung

1. [study.mjs](lab/study.mjs) startet je Versuch und Methode drei eigene
   Node-Prozesse nacheinander. Die Reihenfolge rotiert deterministisch.
   Die Ausgabe des ersten Laufs liefert die Klassifikation. Abweichende
   Folgeläufe würden unter `disagreements` vermerkt. Wiederholungen erhöhen
   die Fallzahl zur Berechnung von Precision und Recall nicht.
2. Die Uhr läuft im Worker von unmittelbar vor der Lockfile-Auflösung bis
   nach der Analyse einschließlich der benötigten Lesevorgänge, Hashes und
   Pfadzuordnungen. Ausgenommen sind Prozessstart, Modulimporte, Build,
   Klassifikationsauswertung, Serialisierung und Berichtserzeugung. Methode
   A erhält keine Artefaktdateien. Der jeweilige Prozesswert
   [maxRSS](https://nodejs.org/api/process.html#processresourceusage)
   enthält auch die bis dahin angefallenen Kosten der Node-Laufzeit. Die
   CSV-Dateien verwenden KiB. Für MiB wird durch 1.024 geteilt.
3. [scoring.mjs](lab/scoring.mjs) interpoliert Quantile bei
   `(n − 1) × q` linear zwischen den sortierten Nachbarn. Laufzeiten werden
   in Millisekunden gespeichert. Dateisystem-Caches werden nicht geleert.
   Mediane und 95. Perzentile beschreiben die Stichprobe und begründen
   keine signifikanten Unterschiede. Die Tabellen verwenden deutsche
   Dezimaldarstellung mit Rundung auf zwei bzw. vier Nachkommastellen.
   Die Ausgangswerte werden vor der Aggregation nicht weiter gerundet.
4. Die Spalte `sha256` in den CSV-Dateien bezieht sich auf das vollständige
   serialisierte Analyseergebnis vor den Messwerten. Verglichen wird bei
   identischer Eingabe. Zusätzlich werden für die drei Originalvarianten
   Wiederaufbauten an einem zweiten Ort verglichen. `payload` bindet Pfade
   und unveränderte JS-Dateien einschließlich ihrer Map-Verweise.
   `bodies` vergleicht als Diagnose die sortierten Inhaltshashes ohne
   abschließenden Map-Verweis und ohne Dateinamen. Es ist kein Integritätsbeleg.
   `maps` und `metadata` binden die jeweiligen Dateien. Zwei leere Map-Mengen
   stimmen ebenfalls überein. `sameDecisions` bezieht sich auf positive,
   bestätigte, ausgeschlossene und strittige Paketversionen, Problemcodes
   und den Status der Vollständigkeit. Es vergleicht nicht jeden Detailtext.
5. Die Eingabeprüfsumme pro Fall bindet das Manifest, das Lockfile, JS,
   berücksichtigte Maps und Metadaten unter ihren relativen Pfaden.
   Die bei D+ zusätzlich lesbaren lokalen Module werden vom Generator
   erzeugt. Ihre Prüfsummen erscheinen bei erfolgreichem Lesen in der
   eigentlichen Analyse. Sie gehören nicht zum gemeinsamen Fallhash.

## Externer Vergleich

[references.mjs](lab/references.mjs) kompiliert ausschließlich die eigenen
synthetischen Webpack-Projekte. Jede JS-Datei muss mit und ohne Plugin
denselben Pfad und Inhalt haben. Der archivierte Nutzlasthash muss mit
dem `full`-Versuch ohne Plugin übereinstimmen. Das Plugin darf den
Optimierungsgraphen des Compilers auswerten. Für Cradle B stehen die
exportierten Statistiken und die Bindung an lokale Dateien zur Verfügung.
Cradle D erhält zusätzlich die Maps. Ein Vergleich der Treffer ist möglich,
die verfügbaren Informationen sind nicht identisch.

Syft und cdxgen erhalten je ein frisches Verzeichnis mit
`package.json` und `package-lock.json` oder ausschließlich die emittierten
JS-Dateien ohne Maps und ohne Paketdateien. Bei der zweiten Sicht gibt es
keine Versionshilfe aus dem Lockfile. Eine leere Komponentenliste lässt
damit keine Aussage über die Leistung in anderen Betriebsarten zu.
Gezählt werden eindeutige, versionierte `pkg:npm/`-Identitäten der
Komponentenliste nach Dekodierung. Projektwurzel und sonstige Datensätze
stehen außerhalb der Zielmenge. `unscored` hält ihre Anzahl fest.
Laufzeitvergleiche zwischen Werkzeugen unterbleiben.

## Reproduktion aus dem Repository

Für den Vergleich mit den archivierten Messungen ist der
[geprüfte Quellstand vor der Versionsanhebung](https://github.com/P-hinn/cradle-cli/commit/5d00213805c76e9964fcb60b21274b6667bc3b41)
maßgeblich. Bereits die geänderte Versionsnummer im Wurzel-Lockfile von
1.1.0 verändert den Methodenhash. Die Archivprüfungen funktionieren auch
vom Release aus. Für eine erneute Messung mit exakt dem damaligen Hash
lässt sich der Ausgangsstand ohne Änderung der Arbeitskopie extrahieren.

```sh
study_dir=$(mktemp -d)
git archive 5d00213805c76e9964fcb60b21274b6667bc3b41 | tar -xf - -C "$study_dir"
cd "$study_dir"
```

Die Wurzel verwendet die bestehende Node-Umgebung. Das getrennte Labor
verwendet derzeit Node `^22.22.2 || ^24.15.0 || >=26.0.0`. Die Umgebung der Hauptmessung
war macOS arm64, Node 26.15.1, npm 11.21.3. Für die Installation der
festgeschriebenen Werkzeugpakete wird ein erreichbares Paketregister
oder ein befüllter lokaler Cache benötigt. Die Experimente verwenden keine
Downloads von Testprojekten und keine Konfiguration eines fremden Projekts.

```sh
npm ci --ignore-scripts
npm run build
cd research/lab
npm ci --ignore-scripts
npm test
node verify.mjs development ../data
node verify.mjs validation ../data
npm run study -- development
npm run study -- validation
npm run verify -- development
npm run verify -- validation
node replication.mjs out
node traces.mjs
node scale.mjs
node controls.mjs
node integration.mjs
```

Die Archivprüfungen benötigen nur Node und Dateien aus dem Repository.
Neue Resultate werden unter `lab/out/` abgelegt. Das Archiv unter
`research/data/` bleibt unverändert. `verify.mjs` prüft die Stichproben
und ihre Prüfsumme, berechnet die Kennzahlen erneut und gibt auch getrennte
Gruppen je Verfahren, Projekt, Bundler und Variante aus. Es zeigt an, ob
Methode und Protokoll zum aktuellen Quellstand passen.

Beim historischen Datensatz sind die Ausgaben `current protocol false`
und `protocol using the archived lab lockfile true` beabsichtigt.
Nach der Hauptmessung wurde ein optionaler XML-Werkzeugzweig aktualisiert
(E09). [archive.mjs](lab/archive.mjs) rekonstruiert den früheren Hash
mit dem [archivierten Labor-Lockfile](data/protocol-lock.json). Dieses
ist ausschließlich ein Eingabebeleg und nicht zur Installation vorgesehen.
Kein Versionswechsel bei den Bundlern oder den direkten Werkzeugen.
Die Tests prüfen zusätzlich alle nicht optionalen Einträge.

[replication.mjs](lab/replication.mjs) vergleicht jeweils beide neu
erzeugten Sätze aus einem Ausgabeverzeichnis mit dem Archiv, prüft die
Kennzahlen und vergleicht anschließend jede einzelne Entscheidung und
die drei Ergebnisprüfsummen pro Gruppe. Bei abweichendem Methoden- oder
Datensatzhash bricht dieser Vergleich ab. Die gesonderten Wiederholungen
unter Node 22 und 24 auf macOS und Node 22 auf Linux sind als
Zusammenfassungen mit Prüfsummen erfasst. `changedInputs` nennt die
abweichenden Eingabehashes, `changedAnalyses` die abweichenden
Ergebnishashes mit Fallkennung und Methode. Die Quellen der Messwerte
sind in E10 und E13 dokumentiert. Ihre Zeitmessungen gehen nicht in die Tabellen des Hauptversuchs ein.

Für eine Regression nach Änderungen an der Engine gibt es zusätzlich
`node replication.mjs --regression out`. Der Modus prüft beide neuen
Messreihen gegen den aktuellen Methoden- und Protokollhash. Datensätze,
Werkzeugversionen, Sollwerte und Wiederholungszahlen müssen zum Archiv
passen. Er dokumentiert die beiden Methodenstände getrennt und prüft
zusätzlich die Dateien der nachträglich ausgelagerten npm-Pfadauflösung
und Lockfile-Erkennung per SHA-256 zum Vergleichszeitpunkt. Geänderte
Entscheidungen oder instabile Wiederholungen führen zu Exitcode 1.
Abweichende Eingabe- und Analysehashes stehen im separaten Bericht
`regression-*.json`. Ein solcher Lauf mit bekannten Daten liefert keine
neue unabhängige Validierung. Die Originaldaten bleiben unverändert.

[traces.mjs](lab/traces.mjs) erzeugt ausgewählte Fälle nochmals, prüft
die Klassifikation mit dem gebauten CLI und schreibt Einzelbelege ohne
Quellinhalt. [scale.mjs](lab/scale.mjs) ist ein nachgelagerter Versuch mit
64, 512 und 2.048 flachen direkten Abhängigkeiten, je drei Wiederholungen
von A bis D und einem minifizierten esbuild-Einstieg. Jedes vierte
importierte Modul ist unbenutzt. Dieser Versuch wird separat ausgewiesen.

[integration.mjs](lab/integration.mjs) erzeugt die 48 Originalfälle neu
und prüft beide Sichten der SBOM gegen die vorhandenen lokalen Schemas.
Der Aufruf benötigt den gebauten CLI-Einstieg, die Entwicklungsabhängigkeiten
der Wurzel und die Laborwerkzeuge. Pro Fall werden die beiden
CycloneDX-Versionen mit gleichzeitiger SPDX-Ausgabe verwendet. Zeit und
Seriennummer sind innerhalb des Laufs fest. Der Prüfwert `documents` bindet
die feste Erzeugungsfolge aus Dateipfad und Hash der acht Dokumente.
Die Ergebnisse der CLI werden mit dem Methodenlauf D abgeglichen.
Die [Übersicht](data/integration.json) hält die geprüften Mengen fest.
Sie enthält keine zusätzlichen Beobachtungen für die Genauigkeitsmessung.

Für den Werkzeugvergleich zusätzlich Syft 1.58.0 und cdxgen 12.9.3
bereitstellen. Das Plugin 5.3.3 ist im Labor-Lockfile enthalten. Das
untersuchte Syft-Archiv für Darwin arm64 wurde vor dem Einsatz anhand
der veröffentlichten Prüfsumme kontrolliert. Für abweichende Plattformen
sind jeweils passende Installationen erforderlich.

```sh
SYFT_BIN="$(command -v syft)" CDXGEN_BIN="$(command -v cdxgen)" npm run references -- development
SYFT_BIN="$(command -v syft)" CDXGEN_BIN="$(command -v cdxgen)" npm run references -- validation
```

Die konkreten Optionen für Syft und cdxgen stehen im Skript. Es deaktiviert
die Syft-Aktualisierungsprüfung, übergibt den Offline-Modus für cdxgen und
unterbindet die Installation von Projektabhängigkeiten. Die kompakte
Auswertung erfasst Identitäten und Zähler. Die externen SBOMs enthalten
teils wechselnde Zeitangaben oder Seriennummern und sind nicht Bestandteil
der deterministischen Cradle-Prüfsummen.

## Ergänzende Gegenproben nach der Validierung

Am 27.12.2026 nach der Auswertung des Hauptversuchs wurden zwei weitere
Kontrollen festgelegt. Sie gehen weder in die Validierungskennzahlen
noch in die Wahl der Entscheidungsregeln ein. Alle vier Bundler sollen
jeweils einen minifizierten Einstieg mit Map erzeugen.

1. Dieselbe Paketversion liegt im verschachtelten Installationspfad.
   Die gleichnamige Hauptinstallation hat eine andere Version.
   Im ersten Durchlauf unterscheiden sich die Moduldateien. Im zweiten
   sind sie bytegleich. Die Map wird nachträglich einmal auf einen
   mehrdeutigen virtuellen Pfad und einmal auf den falschen eindeutigen
   Pfad der Hauptinstallation umgeschrieben. Es werden keine Metadaten
   für die Disambiguierung vorgelegt. Beobachtet wird, welche der beiden
   Versionen D und D+ bestätigen. Durch getrenntes Variieren nur der
   Hauptinstallation und nur der verschachtelten Datei wird kontrolliert,
   welche Kopie den Ausgabewert bestimmt. Bei gleichen Dateien wird keine
   eindeutige Unterscheidung durch Inhaltsvergleich erwartet.
2. Zwei getrennte Builds beziehen den Wert aus unterschiedlichen Paketen.
   Geprüft wird, ob sich die JS-Nutzlast unter Beibehaltung von Pfad,
   Größe, Map-Verweis, Map und Build-Auszug der ersten Variante vertauschen
   lässt. Der erwartete Beitrag ergibt sich aus dem zweiten Build und dem
   enthaltenen Testwert. Die Zuordnung bei erstmaliger Erfassung mit
   veralteter Herkunft wird mit der Integritätskontrolle gegenüber der
   vertrauenswürdigen ersten Aufnahme verglichen. Eine Gleichheit von
   Dateigröße und Pfad ist kein hinreichender Grund für Vertrauen.

[controls.mjs](lab/controls.mjs) erzeugt und prüft die Datensätze.
[Die Beobachtungen](data/controls.json) enthalten unter anderem die Hashes
der konkurrierenden Module und die Dateidifferenzen.
Eine verletzte Vorbedingung muss den Versuch anhalten. Die Zuordnungen
selbst werden als Beobachtung gespeichert, auch wenn sie falsch sind.

## Nachprüfung der Re-Export-Regel

Der nachträgliche [Paarvergleich](lab/reexports.mjs) verwendet dasselbe
Nutzwert-Orakel und dieselben Zählregeln wie D+. Ein positiver
Build-Beitrag zählt weiterhin als Vorhersage. Eine Bestätigung erfordert
stärkere Belege. Je Fall werden die Analyse ohne und mit der zusätzlichen
Prüfung sowie die Wiederholung der Prüfung auf festen Eingaben verglichen.
Das Programm prüft zusätzlich die Ausgabe der regulären D+-Messung in
einem getrennten Prozess. Unterschiede in den Entscheidungen werden
mit Fallkennung und Sollwerten protokolliert.

Die Regel entstand nach der Auswertung des ursprünglichen
Validierungssatzes. Die Wiederverwendung dieser Fälle dient der
Fehleranalyse. Das weitere Kontrollprojekt und ein absichtlich
unvollständiger eingebetteter Quelltext prüfen den Mechanismus und
seine Grenzen. Die [Ergebnisse](QA_PRUEFUNG.md) werden getrennt von
den ursprünglichen Messungen geführt.

## Gegenprobe mit Paketaliasen

Nach dem Bau von Cradle und der Installation der Laborabhängigkeiten
erzeugt `node research/lab/alias-matrix.mjs` ein zusätzliches
Kontrollprojekt in einem temporären Verzeichnis. Vier Lockformate
werden mit vier Bundlern gekreuzt. Je Build werden sechs Varianten
der Map-Verfügbarkeit und der lokalen Quelldateien mit denselben
ausgelieferten JavaScript-Dateien analysiert. Das Marker-Orakel prüft
die Sollwerte an den Chunks unabhängig von den Pfad- und Versionsangaben
der Source Maps. Die Auswertung zählt Bestätigungen getrennt von
reinen Build-Belegen. Die erzeugten SBOMs werden in beiden Formaten
erneut eingelesen und mit `verify-artifact --require-binding` geprüft.

Die Fallwerte und Prüfsummen stehen nach dem Lauf in
`research/lab/out/alias-matrix.json`. Die [Nachprüfung](QA_PRUEFUNG.md)
dokumentiert auch Fälle, bei denen der geplante Eingriff mangels
eingebettetem Quelltext unmöglich war. Die konstruierten Lockdateien
bilden keine vollständigen Installationen der vier Paketmanager ab.

## Zusätzliche Stichprobe für Code-Splitting

Der vor dem ersten Lauf erstellte [Prüfplan](QA_CHUNKS.md) beschreibt
vier zusätzliche Projekte. Neben der bisherigen Build-Auswertung wird
für jede einzelne JavaScript-Datei geprüft, welche Paketversionen durch
Marker belegt sind und welche Cradle ihr zurechnet. Die Messdaten werden
getrennt von den beiden ursprünglichen Datensätzen aufbewahrt.

## Ergänzende Prüfungen zu ausgelieferten Ressourcen

Zwei kontrollierte [Reihen](QA_KONTROLLEN.md) verwenden den vorab
festgelegten Inhalt der separaten Ausgabedatei als Sollwert. Für
dieselben Bytes werden die normale Analyse und der Abgleich mit der
Installation verglichen. Eine richtige benannte Kopie, eine
ausgetauschte oder fehlende Herkunftsangabe und ein tatsächlich
fehlender Paketinhalt sind getrennte Fälle. Die beobachteten
Fehlentscheidungen dienten der Weiterentwicklung. Diese Werte werden
getrennt von der ursprünglichen, unabhängigen Validierung berichtet.

Für [eingebettete Datenpakete](QA_PAKETBUENDEL.md) werden die
Auslieferung eines bekannten Textmarkers und die Herkunft einer
vollständigen Liste getrennt geprüft. Die erste Reihe vergleicht
die Verfahren an denselben Skripten mit und ohne Maps. Der zweite
Versuch verändert die Herkunft bei gleichen Listenwerten und vertauscht
die zugehörigen Metadaten. Beide Reihen dienen der Fehlersuche.

Der [Yarn-Versuch](QA_YARN.md) hält bei identischer Deklaration jeweils
die Version und den Ordner des anfordernden Pakets auseinander. Hier
zählen nur Artefaktbestätigungen als positive Vorhersage. Die im
JavaScript ausgegebenen Testwerte liefern die Sollidentitäten. Die
Auswahl eines Workspaces und die nachträgliche Veränderung von
Installationsangaben werden separat ausgewertet. Sie erhöhen die
Zahl der unabhängig erzeugten Builds nicht.

Der nachträgliche [Versionsversuch](QA_VERSIONEN.md) variiert drei
installierte Versionen, zwei Quelltexte, die Map-Pfade und die
Modulbeiträge. Die korrekte Version wird über den Austausch jeweils
einer Quelldatei und den emittierten Testwert bestimmt. Die so
erzeugten Kontrollen bewerten ausschließlich Artefaktbestätigungen
für dieses eine Paket. In der separaten Wiederholung der bekannten
Studie gilt weiterhin deren umfassendere Definition einer Vorhersage.
