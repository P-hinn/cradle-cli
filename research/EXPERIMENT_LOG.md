# Versuchsprotokoll

Die Einträge bezeichnen tatsächliche Beobachtungen. Zeitangaben sind UTC.
Laufzeiten von Programmen sind keine Arbeitszeitnachweise.

## 27.12.2026 · E00 · Ausgangslauf

- Ausgangszustand siehe [Bestandsaufnahme](PROJECT_DESCRIPTION.md).
- 10:28:38 bis 10:28:46 UTC, macOS arm64, Node 26.15.1, npm 11.21.3.
- Nacheinander `npm run lint`, `npm run typecheck`, `npm test`,
  `npm run build` und `npm run test:package`. Alle fünf Befehle lieferten 0.
  Vitest meldete 57 Testdateien, 1.082 bestandene Tests und 4,40 s.
  Das Paket umfasste 10 Dateien und 163.865 Byte. CLI, ESM und die
  extern verwendbaren TypeScript-Deklarationen bestanden den Pakettest.
- tsdown wies auf die experimentelle Integration der TypeScript-7-API hin.
  Das ist eine Beobachtung des Ausgangsstands. Es wurde kein Test verworfen.

## 27.12.2026 · E01 · Vertikaler Versuch mit esbuild und Vite

Gegen 10:41 UTC wurden mit den Funktionen aus `lab/development.mjs`,
`lab/fixture.mjs` und `lab/bundlers.mjs` zwei eigene Projekte mit gleichem
Quellaufbau erzeugt. Die Werkzeugversionen waren esbuild 0.28.2 und Vite 8.4.6.
Zwei JS-Ausgaben, neun Kandidaten, fünf im Nutzcode verbleibende
Paketversionen. Die Markerprüfung stimmte in allen sechs Builds mit der
Konstruktion überein. Ausgeführt wurde das gebaute CLI mit
`analyze-build <Projekt> --sbom-format both --lang de`.

| Konfiguration | esbuild, bestätigt | Vite, bestätigt |
| --- | ---: | ---: |
| Minifiziert mit Maps | 5 | 2 |
| Ohne Minifizierung mit Maps | 5 | 3 |
| Minifiziert ohne Maps | 0 | 0 |

Im letzten Fall meldeten die esbuild-Metadaten zusätzlich fünf positive
Build-Beiträge. Sie erreichten keine Bestätigung durch die Artefaktanalyse.

**Fehlversuch und Interpretation.** Für eine vollständige Erkennung durch
Zuordnung gültiger Ausgabepositionen sprach die Überlegung, dass jeder
verbleibende Wert aus einer Ursprungsdatei stammt. Im minifizierten
Vite-Beispiel waren beide Versionen von `small-lib` und der Wert aus
`local-alias` im JS nachweisbar. Die Quellen kamen im Quellenfeld vor,
aber kein gültiges Segment zeigte auf diese drei Quellen. Die Werte standen
direkt in den Ausdrücken der Verbraucher. Ohne Minifizierung fehlten noch
zwei Zuordnungen. Die Beobachtung belegt keinen einzelnen ursächlichen
Optimierungsschritt. Die Quellenliste pauschal als Beweis anzuerkennen
würde auch ausdrücklich konstruierte, unbenutzte Einträge bestätigen.
Ebenso würde die Suche nach den Testmarkern in der Engine das Orakel
entwerten. Beide Ansätze wurden verworfen.

Beim ersten Testlauf des Prototyps um 10:42 UTC bestanden 32 Tests in
`test/build/prototype.test.ts`, einschließlich der lokalen Schema-Validierung.

## 27.12.2026 · E02 · Übertragung auf Rollup und Webpack

Mit demselben Entwicklungsprojekt und minifizierten Ausgaben bestätigte
Rollup fünf, Webpack vier der fünf im JS beobachteten Paketversionen. Für
`small-lib@1.0.0` lag in Webpack ein Build-Hinweis vor. Webpack führte
Module ohne eigene Chunk-IDs als verwaist und zugleich unter einem
zusammengefassten Modul mit Chunk-ID. Die Interpretation
„keine eigenen Chunks bedeutet ausgelassen“ hätte positive Beiträge
verloren. Der Adapter wertet deshalb bei verschachtelten Modulen die
Zuordnung zum Eltern-Chunk aus und bewahrt die Einzelbeobachtungen.

Bis 10:52 UTC bestanden 78 zusätzliche Tests. Darunter waren gleiche
Dateigrößen bei verändertem Inhalt, mehrere Modulversionen, eine
ausgelassene Ausgabedatei und ein Nullbeitrag gegen eine Map-Position.

## 27.12.2026 · E03 · Vorprüfung der Referenzwerkzeuge

Gegen 10:52 UTC wurden die Webpack-Ausgaben mit und ohne das CycloneDX
Webpack Plugin byteweise verglichen. Die JS-Dateien stimmten überein.
Das Plugin führte sieben Identitäten, davon die fünf positiven Fälle und
zwei weitere (`@cradle-study/unused` und `reexport-only`). Syft und cdxgen
fanden in der getrennten Eingabe aus Manifest und Lockfile jeweils neun
npm-Identitäten ohne Projektwurzel und im Verzeichnis nur mit JS keine.

Die erste Auswertung griff ohne Prüfung auf den Namen der
Metadaten-Wurzel zu und scheiterte bei einer Ausgabe ohne solche Wurzel.
Die Korrektur wertet die Komponentenliste anhand der npm-PURL aus,
dekodiert den Namensraum und schließt die bekannte Projektwurzel aus.
Andere Identitäten werden gezählt, aber nicht als npm-Pakete gewertet.
Das Skript `lab/references.mjs` reproduzierte die Beobachtung um 11:08 UTC.

## 27.12.2026 · E04 · Pfadverlust, Mehrdeutigkeit und Kontrollfehler

- Ein Test mit zwei ausgelagerten Maps scheiterte um 10:59 UTC beim
  Kontrollfall mit nur einer Map. Die relative Quelle `../node_modules/…`
  gehörte zu einer Map in einem Unterverzeichnis. Die Datei lag im Test
  direkt an der Projektwurzel. Nach Korrektur des Testpfads bestanden
  beide Fälle. Das Verfahren lockert für diesen Fall keine Pfadregel.
- Alle vier Bundler hatten im Entwicklungsprojekt Quelltext in
  `sourcesContent` eingetragen. Das motivierte den Zusatzversuch D+.
  Die Zuordnung vergleicht den SHA-256-Wert des eingebetteten Texts mit
  lokalen Moduldateien. Es genügt nicht, dass die einzige verfügbare
  Installation passt. Alle konkurrierenden Dateien und Manifeste müssen
  vorliegen. Fünf gesonderte CLI-Tests bestanden um 11:02 UTC.
- Im ersten Aufbau mit zwei getrennten Verzeichnissen brach der Test um
  11:03 UTC wegen verschiedener Vite-Dateinamen ab. Im minifizierten
  Einstieg unterschieden sich die Map-Verweise. Ohne Minifizierung
  enthielten Kommentare unterschiedliche Pfade. Das Orakel meldete
  dieselben fünf Paketversionen. Die ursprüngliche Gleichheitsprüfung
  vermischte zwei Eigenschaften. Seitdem sind *unveränderte Eingabe*,
  *Bytegleichheit nach neuem Build* und *gleiche Paketentscheidungen bei
  verändertem Speicherort* getrennte Messgrößen. Die Dateihashes bleiben
  ungekürzt. Die zusätzliche Diagnose ohne Map-Verweis ersetzt sie nicht.
- Ein gezielt auf die Wurzel verkürzter Pfad der verschachtelten Version
  führte um 11:04 UTC bei D+ dazu, dass auch eine korrekte, unabhängig
  beobachtete Zuordnung der Wurzelversion in einer anderen Datei verlorenging.
  Statt des pauschalen Verwerfens der gesamten Paketinstanz sperrt das
  Verfahren die strittige Zuordnung. Der Konflikt bleibt protokolliert und
  verhindert die Freigabe mit `--strict`. Eine Regression prüft die Liste
  der verbliebenen CycloneDX-Fundorte.

## 27.12.2026 · E05 · Entwicklungslauf und Festschreibung

Ab 11:06:06 UTC wurden erstmals alle 44 Fälle des Entwicklungsprojekts
einschließlich der gezielten Veränderungen gemessen. 684 Einzelläufe in
228 Dreiergruppen lieferten innerhalb jeder Gruppe denselben Hash.
Der aggregierte F1-Wert betrug für A 0,7143, für B 0,5942, für C 0,7320
und für D 0,8204. Bei 9 von 12 Wiederaufbauten waren die JS-Ausgaben
einschließlich Pfadnamen gleich. In allen 12 Fällen blieben die betrachteten
Paketentscheidungen stabil. Dieser Vorlauf war Teil der Entwicklung.

Danach wurden der Umgang mit abweichenden Versionsanforderungen, die
Einstufung einfacher Namenszuordnungen und der protokollierte Eingang der
Manifestdaten ergänzt. Der Generator erhielt Unterstützung für CommonJS
und lokale Arbeitsbereiche. Um 11:10:54 UTC wurden Methode, Protokoll und
beide Projektmengen als [Prüfsummen](data/protocol.json) festgehalten.
Zu diesem Zeitpunkt war noch kein Validierungsprojekt ausgewertet.
Der lokale Datensatz ist weder eine externe Hinterlegung noch ein
manipulationssicherer Zeitnachweis.

## 27.12.2026 · E06 · Hauptmessung mit festgeschriebener Methode

- 11:10:54,886 bis 11:11:39,249 UTC. Erneuter Entwicklungslauf mit
  [44 Fällen](data/development.json) und [684 Messungen](data/development.csv).
- 11:11:42,840 bis 11:13:26,982 UTC. Erster Lauf auf den [drei getrennten
  Validierungsprojekten](data/validation.json) mit 36 Originalfällen
  und 64 Kontrollen, [1.572 Messungen](data/validation.csv).
- Die Engine- und Protokollprüfsummen beider Läufe stimmen mit der
  Festschreibung überein. Das Orakel akzeptierte die Sollwerte aller
  Builds. Es gab innerhalb der Dreiergruppen keine Abweichung im Hash
  des serialisierten Ergebnisses. Die Klassifikation wurde nach Sichtung
  der Validierungsfehler nicht verändert.

D erkannte 317 der 428 positiven Validierungsvorkommen und meldete
13 weitere. Die Herkunftskanäle ergänzten einander in der Kontrolle
mit wechselseitigen Lücken. Bei einem künstlichen Widerspruch lag der
F1-Wert von D dagegen unter C. Die Erwartung eines allgemeinen Vorteils
der Verknüpfung gilt damit nicht. Die [Ergebnisse](RESULTS.md) enthalten
auch Enthaltungen, falsche Bestätigungen und den Zusatzlauf mit
ausdrücklich zugesicherter Vollständigkeit.

## 27.12.2026 · E07 · Referenzen und Überprüfung der Eingaben

Beim Referenzlauf gegen 11:14 UTC unterschieden sich die Prüfsummen
für eine gemäß Einzelvergleich identische JS-Nutzlast. Die Hauptmessung
bezog den Pfad ab Projektwurzel einschließlich `dist/` ein. Im
Referenzversuch begann der Pfad unterhalb von `dist/`. Der interne
Vergleich mit und ohne Plugin verwendete auf beiden Seiten dieselbe
Konvention und war davon nicht betroffen. Nach Vereinheitlichung der
Pfadangabe wurden die Referenzen von 11:15:07 bis 11:15:16 UTC wiederholt.
Jetzt stimmten die JS-Prüfsummen für alle vier Projekte auch mit der
Hauptmessung überein. Die ermittelten Paketmengen blieben gleich.

In der Validierung enthielt die Plugin-Ausgabe drei zusätzliche
Paketversionen relativ zum Nutzwert-Orakel. Syft und cdxgen führten im
Inventar je zehn weitere und bei isolierten JS-Dateien keine der 13
gesuchten Paketversionen. Die Beobachtungen gelten nur für diese
Eingaben und Betriebsarten. Der Vergleich begründet keine allgemeine
Bewertung der Programme.

## 27.12.2026 · E08 · Fehleranalyse und Größenversuch

Bei der Kontrolle von `validation-interop` ab 11:14 UTC zeigte das
lesbare esbuild-Ergebnis für `facade-bridge` eine Konvertierung
`__toESM(require_common_reader(), 1)`. Der Re-Export lieferte keinen
eigenen Testwert. Trotzdem gab es einen realen JavaScript-Ausdruck mit
64 zugeordneten Bytes und zwei Map-Positionen, minifiziert 15 Bytes und
drei Positionen. Die Entscheidung, ihn nachträglich als richtig zu zählen,
wurde verworfen. Für diese Fragestellung bleibt die Abweichung ein Fehler.
Das Gegenbeispiel begrenzt zugleich die Aussage des bisherigen Orakels.

Gegen 11:17 UTC wurden sieben ausgewählte Fälle mit dem CLI nochmals
erzeugt, auf Übereinstimmung geprüft und als [Belegauszüge](data/traces.json)
gesichert. Von 11:17:35 bis 11:17:40 UTC folgten 36 Einzelmessungen des
[Größenversuchs](data/scale.json). Er betrachtet einen flachen
esbuild-Aufbau und ist getrennt von der Hauptmessung auszuwerten.

Gegen 11:18 UTC erfolgte die Prüfung abweichender Wiederaufbauten.
Neben den Vite-Abweichungen aus E04 blieb bei Rollup für CommonJS ein
Arbeitsverzeichnis hinter einem führenden Nullzeichen in einer virtuellen
Modulkennung erhalten. Auch `originalLength` war in einem Paar mit 447
und 455 verschieden. In der Webpack-Statistik für `validation-workspaces`
erschien einmal `filter-left`, einmal `filter-right` als Importeur
von `shared-filter`. Die Differenzen wurden nicht aus den gemessenen
Rohdaten entfernt. Die Paketentscheidungen blieben hier stabil.

## 27.12.2026 · E09 · Kompatibilitätsprüfung und Werkzeugstand

Gegen 11:25 UTC bestanden zwei lokale Zwischenprüfungen in getrennten
Kopien mit Node 22 und 24 mit damals jeweils 1.180 Tests. Um 11:27 UTC
wurde ein aus dem Referenzcommit gebautes Paket gegen den neuen CLI-Stand
verglichen. Sieben Projekte, jeweils Produktion mit CycloneDX 1.6 auf
Englisch und einschließlich Entwicklungsabhängigkeiten mit CycloneDX 1.7
auf Deutsch. Jeweils dieselbe Seriennummer und Zeit. Verglichen wurden
die Standardausgabe von `scan --offline`, HTML, Findings-JSON, beide
SBOMs sowie die JSON-Ausgaben von `licenses` und `diff`. Alle 98
Vergleiche waren bytegleich. Die Prüfung deckt diese Konfigurationen ab.

Um 11:32 UTC meldete `npm audit` im separaten Versuchslabor neun
Einträge, davon acht mit Einstufung „moderate“ und einen mit „high“.
Der optionale XML-Zweig des CycloneDX-Plugins enthielt über
`libxmljs2` einen veralteten `node-gyp`-Teilbaum. Beim Weglassen
optionaler Abhängigkeiten gab es keine Meldungen. In Cradles
Laufzeitabhängigkeiten gab es ebenfalls keine Meldungen. Nach Festlegung
von `node-gyp` auf 13.2.0 allein in diesem Zweig und Neuinstallation mit
`--ignore-scripts` meldete auch der vollständige Laborlauf null Treffer.
Die Warnung über das veraltete optionale `prebuild-install` blieb.
Die Laborwerkzeuge verwenden JSON. Die optionale XML-Ausgabe wurde nicht
erprobt. Das [ursprüngliche Lockfile](data/protocol-lock.json) ist
ein passiver Nachweis, keine Installationsempfehlung. Die direkten
Werkzeugversionen und alle nicht optionalen Pakete blieben gleich.

## 27.12.2026 · E10 · Wiederholungen in getrennten Kopien

- 11:31:35 bis 11:34:23 UTC. [Node 22.24.0](data/replication-node22.json)
  mit dem ursprünglichen Werkzeugstand.
- 11:35:37 bis 11:38:18 UTC. [Node 24.24.0](data/replication-node24.json)
  mit dem aktualisierten optionalen Werkzeugzweig. Das aktive Protokoll
  hat nun einen anderen Hash. Die Engine-Prüfsumme blieb gleich.
- 11:35:46 bis 11:36:00 UTC. Erneuter Werkzeugvergleich mit aktuellem
  Laborstand. Werkzeugversionen, Nutzlasthashes und vollständige
  Ergebnislisten einschließlich Zählwerten stimmten für beide Datensätze
  mit E07 überein.

In jeder der beiden getrennten Kopien stimmten alle 228 und 524
Paketentscheidungen je Fall und Verfahren mit E06 überein. Von den
100 Validierungseingaben stimmten jeweils 93 byteweise überein.
Die Kontrollläufe dienten nicht dem Zeitvergleich. Sie liefen teils
parallel zu anderen Prüfungen auf demselben Rechner.

## 27.12.2026 · E11 · Gegenproben und Bindung der Herkunftsangaben

Nach Festlegung der [ergänzenden Gegenproben](METHODOLOGY.md) entstanden
von 11:39:03 bis 11:39:04 UTC je Bundler drei Builds mit zwei Versionen
und zwei Builds mit austauschbaren Nutzwerten. Die [Einzelbelege](data/controls.json)
zeigen eine Fehlzuordnung bei allen vier Bundlern, wenn der falsche
Installationspfad eindeutig erscheint und beide Moduldateien bytegleich
sind. D+ erkennt den Fall mit unterscheidbaren Dateien, aber nicht mit
gleichen Dateien. Eine pauschale Fehlerfreiheit des Verfahrens ist damit
widerlegt. Beim Tausch der JS-Nutzlast unter Beibehaltung der alten
Herkunftsdaten bestätigte die erstmalige Analyse in allen vier Fällen
das alte Paket. Die Prüfung gegen die vorherige vertrauenswürdige
Dateimenge erkannte den Tausch in allen vier Fällen.

Um 11:39:48 UTC zeigten zwei neue Regressionstests ein anderes Problem.
Für ein unverändertes Artefakt wurde nur der externe esbuild-Auszug
geändert. Beide früheren SBOMs bestanden die Prüfung trotz abweichender
Herkunftsbelege. Der bisherige Vergleich band Dateimenge und Graph.
Die SBOM-Ausgabe bindet nun auch die vollständige Analyse durch einen
zusätzlichen Digest. Um 11:40 UTC bestanden beide Kontrollen einschließlich
der Gegenprobe mit umsortierten JSON-Schlüsseln. Die Änderung betrifft
die Dokumentprüfung. Die Klassifikationsmethode bleibt unverändert.

## 27.12.2026 · E12 · Auslieferungs- und Regressionstests

- Um 11:49 UTC wich in der Prüfung der Ergebnistabellen der gerundete
  Median des Metadatenverfahrens im kleinen Größenversuch ab. `8.155`
  ergibt über `toFixed(2)` die Zeichenfolge `8.15`. Die Tabelle verwendet
  deutsche Dezimalrundung und zeigt 8,16 an. Nach Festlegung einer
  einheitlichen Darstellung mit `de-DE` bestanden die Tabellenprüfungen.
  Die Messwerte blieben unverändert.
- Ab 11:51 UTC bestanden lokal auf macOS arm64 unter Node 22.24.0,
  24.24.0 und 26.15.1 jeweils 1.192 Vitest-Tests in 64 Dateien,
  Format- und Typprüfung, Build und Paketprüfung. Das erzeugte Paket
  umfasste 10 Dateien und 198.694 Byte. Die 69 öffentlichen ESM-Exporte
  des Referenzstands bestanden mit denselben Laufzeittypen fort. Es
  kamen elf hinzu. Die erneute Gegenprüfung aus E09 ergab wieder 98
  von 98 bytegleichen Ausgaben. Sie umfasste `express-service`,
  `npm-basic`, `npm-duplicates`, `npm-workspaces`, `pnpm-basic`,
  `yarn-classic-basic` und `yarn-berry-basic`.
- Auf Linux arm64 lief dieselbe Prüfung in einem lokalen Debian-Container
  mit Node 22.23.2 durch. Im Alpine-Container mit Node 24.21.0 fehlte
  zunächst Bash für vier bestehende Tests der GitHub Action. Bei der
  nächsten Übertragung enthielt das Archiv zusätzliche macOS-Begleitdateien
  mit Präfix `._`. Unter anderem wurden diese als weitere Workflow-Dateien
  gelesen. Nach Installation von Bash im temporären Container und Übernahme
  nur der Projektdateien bestanden auch dort alle Prüfungen. Kein Test
  wurde dafür abgeschaltet. Es fand kein Windows-Lauf statt.
- Um 11:54 UTC wurde das lokal gepackte Archiv separat installiert.
  Das externe TypeScript-Beispiel sowie alle vier Befehle und
  `scan --offline --include-dev --build-analysis` funktionierten mit der
  Mindestlaufzeit Node 22.9.0. Das Beispiel lieferte fünf bestätigte
  Paketversionen und vier offene Entscheidungen.
- 11:55:20 bis 11:55:43 UTC. [CLI- und Schemaprüfung](data/integration.json)
  mit 48 Originalfällen, 96 Analysen und 384 SBOM-Prüfungen. Kein Fehler
  beim Abgleich mit den Paketmengen aus E06. Die Fälle wurden zusätzlich
  mit den drei Prüf- und Vergleichsbefehlen ausgewertet. Das ist eine
  Integrationsprüfung. Der Versuch liefert keine zusätzliche unabhängige
  Stichprobe für die Forschungsfragen.

## 27.12.2026 · E13 · Linux-Gegenprüfung

Von 11:54:04 bis 11:56:22 UTC liefen Entwicklung und Validierung mit
Node 22.23.2 und npm 10.9.8 in einem lokalen Debian-Container auf
Linux arm64. Dabei wurde der aktualisierte Laborstand verwendet. Die
[Ergebnismengen](data/replication-linux-node22.json) stimmten in allen
228 und 524 Gruppen mit E06 überein. Alle sechs geänderten
Validierungseingaben entfielen auf die Rollup- und Webpack-Fälle aus E08.
Nur bei geänderter Eingabe gab es unterschiedliche Analyseprüfsummen.
Auch die nachfolgend wiederholten Gegenproben aus E11 ergaben dieselben
Paketentscheidungen und Dateidifferenzen.

Gegen 11:57 UTC wurden die drei Vergleichsübersichten aus den
aufbewahrten Wiederholungsläufen nochmals erzeugt. Sie enthalten nun
auch die betroffenen Fallkennungen und abweichenden Prüfsummen.
Der Zeitpunkt `compared` nennt den Vergleich. `started` und `finished`
stammen aus den ursprünglichen Läufen.

## 27.12.2026 · E14 · Abschlussprüfung

Nach Ergänzung der Archivprüfungen liefen ab 11:57 UTC Formatprüfung,
Typprüfung, 1.192 Projekttests, 13 gesonderte Laborprüfungen, Build und
Paketprüfung auf den fünf in E12 genannten Kombinationen. Unter Alpine
brach in diesem Lauf der Abruf von `yaml` aus dem npm-Register während
der Installation des lokal gepackten CLI mit `ECONNRESET` ab. Beim
vollständigen Wiederholungslauf von 12:32:41 bis 12:33:10 UTC mit
erneuten Abrufversuchen bestanden auch dort alle Schritte. Die
Paketprüfung erfordert ein erreichbares Register oder einen befüllten
Cache. Die eigentliche Artefaktanalyse benötigt keinen Netzzugriff.

Die letzte lokale Prüfung mit `npm audit` lieferte für das Hauptprojekt,
seine Laufzeitabhängigkeiten allein und den aktuellen Laborstand jeweils
null Meldungen. Das ist eine Momentaufnahme der abgefragten Datenbank.
Die von tsdown ausgegebene Warnung zum experimentellen TypeScript-7-API
war bereits bei E00 vorhanden.

## 28.12.2026 · E15 · Prüfung nach der Veröffentlichung von 1.1.0

Die [Nachprüfung](QA_PRUEFUNG.md) dokumentiert die Rekonstruktion des
Ausgangsstands, die getrennten Vergleiche der Paketmanager, die
Wiederholungen bekannter Fälle und die Gegenproben mit wirklichen
Bundler-Ausgaben. Der [Versuch zum Code-Splitting](QA_CHUNKS.md)
trennt die zuerst festgelegte Auswertung vom späteren Nachtest mit
einer geänderten Regel. Die ursprünglichen Messungen aus E00 bis E14
bleiben erhalten.

Die [ergänzenden Kontrollen](QA_KONTROLLEN.md) beschreiben die Prüfung
der Rollen in Workspaces und den Nachweis umbenannter oder separat
ausgelieferter Dateien. In der ersten Serie mit Binärressourcen
führte ein externer Import zu falschen Ausschlüssen. Die Korrektur
hält mehr Entscheidungen offen. Die Dokumentation weist den Verlust
zutreffender Ausschlüsse und die verbleibenden fehlenden Bestätigungen
getrennt aus. Die neuen Kontrollfälle waren bei der Anpassung bekannt.

## 28.12.2026 · E16 · Datenpakete in JavaScript-Bündeln

Die [Kontrollreihe](QA_PAKETBUENDEL.md) ergänzt E15 um 20 Builds mit
sechs installierten Paketen. Der kombinierte Ansatz lieferte für
160 von 192 erwarteten Paketbeiträgen positive Vorhersagen. 72 ließen
sich im Artefakt bestätigen. Der Abgleich mit der Installation brachte
hier keinen zusätzlichen Treffer. Bei vertauschten Metadaten hätte
ein Vergleich der eingebetteten Listen zehn falsche Bestätigungen
erzeugt. Die Zusatzregel wurde verworfen. Die Paarversuche entstanden
nach Sichtung der ersten Messreihe.

## 28.12.2026 · E17 · Gleich geschriebene lokale Yarn-Verweise

Bei drei Anwendungen änderte die Reihenfolge der Lockdatei die
ausgewählte Version. Die erste Korrektur berücksichtigte den Anforderer,
ließ aber die physischen Kopien in den Bündeln mehrdeutig. Erst der
Abgleich über Locator, Installationsort und beide Manifeste erfasste
auch die kopierten Pakete unter abweichenden Installationsnamen.
Die [Kontrollreihe](QA_YARN.md) vergleicht den lokalen Stand mit 1.1.0
an 64 Builds. Die Zahl richtiger Auslieferungsbestätigungen stieg von
30 auf 416, die Zahl falscher Bestätigungen sank von 58 auf 0.
224 tatsächlich enthaltene Beiträge blieben unbestätigt.
Die 96 ergänzenden Auswertungen teilen dieselben Builddateien.
Alle Varianten dienten der Fehlersuche und Weiterentwicklung.

## 28.12.2026 · E18 · Paarweiser Abgleich und Wiederholungsprüfungen

Die [Wiederholung](QA_ABGLEICH.md) prüfte die archivierten Entscheidungen
aller 752 Fall-Methoden-Paare und die zwölf ergänzenden Testreihen.
Ein Vergleich mit 1.1.0 auf jeweils denselben neu erzeugten Eingaben
trennte Änderungen an Quellpositionen, Modulpfaden und Erklärungen von
abweichenden Eingabedateien. Je System wurden 1.504 Analysen und 9.024
SBOMs geprüft. Die bekannte Fehlzuordnung bei Re-Exporten besteht ohne
Zusatzprüfung fort. Die Zeitmessungen sind eigene Versuche mit getrennt
ausgewiesenen Vergleichsständen.

## 28.12.2026 · E19 · Lizenzen in ausgewählten Peer-Kontexten

Der [Teilversuch](QA_KONTROLLEN.md#lizenzangaben-je-pnpm-peer-installation)
trennte die Deklaration eines gemeinsamen Pakets von den Angaben der
erreichbaren Kopien. Die erste Korrektur löste den Fall zweier getrennter
Workspaces, ließ aber Sperren bei gemeinsam erreichten Kopien offen.
Nach Überarbeitung wurden 18 Auswertungen an einer kontrolliert
veränderten pnpm-Installation sowie 378 Auswertungen erzeugter Graphen
mit der jeweiligen Vorgabe abgeglichen. Der
[Vergleich](qa/peer-licenses.json) bezieht sich auf den lokalen Stand
aus E18 und den nachfolgenden Entwicklungsstand. Die ursprüngliche
Hauptstudie wurde dadurch nicht erweitert.

## 28.12.2026 · E20 · Gemeinsame Quelldateien mehrerer Versionen

Eine Gegenprobe mit drei Installationen ergab zunächst vier falsche
Bestätigungen in den neun CLI-Tests. Der Bytevergleich überging einen
Widerspruch, sobald mehrere andere Dateien passten. Die Korrektur
erhält diese Einschränkung bis nach der Auswertung der Build-Metadaten.
Der erste Versuch mit einem Literal ergab bei Vite keine zugeordnete
Position. Die Reihe wurde um einen Objektwert ergänzt. Eine erste
optionale Regel griff nur bei nachweislich gleichen Dateien. Vier
weitere Regressionstests zeigten, dass fehlende oder abweichende
Vergleichsdaten den Nachweis dadurch wieder verstärken konnten.
Die überarbeitete Regel verlangt eine Stützung der Pfadangabe bei
konkurrierenden Installationen. Der [Versuchsbericht](QA_VERSIONEN.md)
trennt die 64 kontrollierten Builds und ihre 224 Auswertungen von der
Wiederholung der bereits bekannten 144 Fälle. Die verbleibenden
Fehlzuordnungen sind in der Auswertung enthalten.
