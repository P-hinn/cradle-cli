# Nachprüfung des Entwicklungsstands nach 1.1.0

Dieser Bericht enthält mehrere Zwischenstände. Der
[erneute Abgleich](QA_ABGLEICH.md) führt die Programmstände auf denselben
Eingaben aus, benennt die geänderten Felder und ergänzt für jede der
9.024 SBOMs eine Schemaprüfung.

## Gegenstand und Ausgangslage

Am 27. und 28.12.2026 (UTC) wurde der lokale Entwicklungsstand mit
[`564a886`](https://github.com/P-hinn/cradle-cli/commit/564a886abb5ce3bd2d42d77cc1c9124847e879ea)
verglichen. Der unveränderte Ausgangsstand bestand 1.192 Projekttests
und 13 Prüfungen der archivierten Studie. Die Tests verwendeten eine
saubere Arbeitskopie. Lokal installierte Abhängigkeiten in einzelnen
Fixtures und noch nicht heruntergeladene Dateien hatten den ersten
Durchlauf gestört. Die Kopierhilfe für reine Lockfile-Projekte lässt
lokale Installationen und alte Berichte jetzt aus. Tests der tatsächlich
installierten Pakete stellen ihre Eingaben ausdrücklich bereit.

Ziel war zu prüfen, ob sich die Laufzeit und der Speicherbedarf senken
lassen, ohne zusätzliche Zuordnungsfehler zu erzeugen. Dazu kamen
Gegenproben für widersprüchliche Belege, private Source Maps und die
Bindung der SBOM an gespeicherte Messungen. Die hier verwendeten Daten
waren bereits bekannt. Die Nachprüfung ist ein Regressionstest. Sie
erweitert die unabhängige Stichprobe aus [RESULTS.md](RESULTS.md) nicht.

## Beobachtete Fehler und verworfene Annahmen

- Ein externes Modul ohne Importeur wurde der obersten Installation
  zugeordnet. Bei konkurrierenden Workspace-Aliasen konnte sogar die
  Reihenfolge der Manifeste über einen Ausschluss entscheiden. Die
  Auswertung behält jetzt alle Kandidaten. Der erste Korrekturversuch
  ließ eine ausdrücklich unbekannte dritte Installation wie einen
  verkürzten Pfad aussehen. Ein bestehender Gegenversuch schlug fehl.
  Diese Fälle bleiben nun getrennt.
- Einzelne esbuild-Beiträge waren kleiner als die Ausgabedatei, ihre
  Summe aber größer. Eine Einzelprüfung hätte zugleich positive und
  negative Aussagen aus einer unplausiblen Zeile übernommen. Cradle
  bindet in diesem Fall keinen Beitrag der Ausgabe.
- Ein direkt hinter minifiziertem Code stehender Verweis konnte übersehen
  werden. Der Name einer benachbarten Map hätte dann einen fremden Link
  überstimmt. Ein zusätzlicher Test trennt Zeichenketten mit einem
  ähnlichen Text vom abschließenden Verweis.
- Gleiche Inventarprüfsummen belegten keine unveränderte Komponentenliste.
  Ausgetauschte oder entfernte Einzelbelege und fehlende Scope-Angaben
  ließen sich mit einem unveränderten Kopf kombinieren. Die optionale
  Bindungsprüfung gleicht die Multimenge der Komponenten samt Spuren ab.
- Unter macOS waren `dist` und `DIST` auf dem Testvolume dasselbe
  Verzeichnis. Ein rein textueller Pfadvergleich erlaubte Berichte im
  untersuchten Baum. Die Gegenprobe prüft das Verhalten des jeweiligen
  Dateisystems und verlangt die Trennung anhand der Verzeichnisidentität.
- npm 11.21.3 ließ bei selbst erzeugten Lockdateien den Paketnamen
  eines verlinkten Workspace-Mitglieds weg, dessen Name dem Verzeichnis
  entsprach. Bei einem privaten Mitglied fehlte zusätzlich die Version.
  Der bisherige Resolver verlor dadurch auch erreichbare Kindknoten.
  Die Gegenprobe erhält jetzt das Mitglied ohne erfundene Version und
  fragt für dessen Abhängigkeit `ms@2.1.3` den simulierten OSV-Dienst ab.
  Ein zweiter Test prüft die Trennung eines installierten Peers von einem
  zusätzlich als Entwicklungsabhängigkeit deklarierten Peer. Das Beispiel
  mit `api`, `ms` und `debug` ergab zwei Komponenten in Produktion und
  drei mit Entwicklungsabhängigkeiten. Die erzeugten SPDX- und
  CycloneDX-Inventare lieferten dafür dieselben Paketmengen.

Die Fälle sind unter [test/build](../test/build/),
[test/cli](../test/cli/) und [test/resolve](../test/resolve/) hinterlegt.

## Vergleich der Paketmanager

Für den Abgleich wurde ein privates Testprojekt mit drei Aliasen
erstellt. Die unter `first`, `logger` und `my-is` installierten Pakete
waren `ms@1.0.0`, `debug@4.3.7` und `@sindresorhus/is@7.0.1`. Zusätzlich
benötigte `debug` eine zweite Version von `ms` (2.1.3). Ein vierter Alias
für `minimist@1.2.0` gehörte nur zur Entwicklung. Die vier Paketmanager
erzeugten eigene Lockdateien bei abgeschalteten Installationsskripten.
Die anschließenden Scans liefen offline.

| Paketmanager | Passende Paare aus Name und Version in 1.1.0 | Neuer Stand in Produktion | Neuer Stand mit Entwicklungsabhängigkeiten |
| --- | ---: | ---: | ---: |
| npm 11.21.3 | 4 von 4 | 4 von 4 | 5 von 5 |
| pnpm 10.18.0 | 0 von 4 | 4 von 4 | 5 von 5 |
| Yarn Classic 1.22.22 | 1 von 4 | 4 von 4 | 5 von 5 |
| Yarn Berry 4.5.0 | 4 von 4 | 4 von 4 | 5 von 5 |

Die pnpm-Kante enthielt bereits den Zielnamen im Versionsfeld. Das
zusätzliche Voranstellen des Alias ergab einen nicht vorhandenen Schlüssel.
Yarn Classic lieferte vier Komponenten, davon drei unter dem Alias.
In den acht neuen Scans stimmten CycloneDX und SPDX überein. Eine
synthetische Map mit je einer Position pro direktem Produktionsalias
bestätigte in allen acht Fällen die drei erwarteten Versionen. Aus der
Lockdatei allein ließen sich bei pnpm und Berry keine Lizenzen ablesen.
Die [Regressionstests](../test/resolve/registry-aliases.test.ts) enthalten
gekürzte Eingaben, kontrollierte lokale Manifeste und eine simulierte
OSV-Abfrage. Diese gezielte Fehlernachstellung liefert keine Schätzung
für die Verbreitung solcher Fehler.

In einer [zweiten pnpm-Probe](../test/resolve/pnpm-inventory.test.ts)
wurden ein Workspace und eine Registry-Kopie von `ms@2.1.3` zunächst
zusammengefasst. Ein Pfad im virtuellen Speicher bestätigte fälschlich
den Workspace. Nach der Trennung ergaben sich sechs Installationen mit
fünf verschiedenen Paket-URLs. Getrennte Prüfungen der fünf Modulpfade
ordneten jeden Treffer genau der erwarteten Installation zu. Beide
SBOM-Formate erhielten nach dem Wiedereinlesen die sechs Knoten und die
unterschiedlichen ausgehenden Kanten der gleichnamigen Kopien.

Der Abgleich der fünf Projekte aus [test/corpus](../test/corpus/) mit
und ohne Entwicklungsabhängigkeiten umfasste 3.563 Komponenten über
zehn Graphen. Knoten und Kanten blieben erhalten. Elf Hinweise zu
Entwicklungsinstallationen entfielen im Produktionsumfang, davon drei
bei Angular, sechs bei Next.js und zwei bei Yarn Berry. Für `tslib`
blieb die reguläre Installation erhalten. Der entfallene Hinweis betraf
eine zweite, mit einem Entwicklungswerkzeug gebündelte Kopie derselben
Version. Bei Yarn Berry wechselten außerdem 53 ausdrücklich als
optional markierte Pakete im Entwicklungsscan von `prod` zu `optional`.

### Peer-Kontexte bei pnpm

Zwei Testanwendungen verwendeten `react-dom@18.2.0`. Bei der von pnpm
10.18.0 erzeugten Installation verwies A auf `react@18.2.0`, B auf
`react@18.3.1`. Installationsskripte waren abgeschaltet. Der Abgleich
las die lokalen Verknüpfungen und Manifeste, ohne die Pakete zu laden.
Die bisherige Zusammenfassung nach Name und Version überschrieb die
erste Peer-Kante mit der zweiten. In A erschienen beide Versionen.
Eine umgekehrte Reihenfolge der Snapshots vertauschte den Fehler.
Die Vereinigung aller Kanten vor der Workspace-Auswahl würde beiden
Anwendungen zusätzliche Abhängigkeiten zuschreiben.

Die korrigierte Auswahl folgte in beiden Fällen dem tatsächlich
installierten Peer. Die zwei Workspace-Inventare enthielten je fünf
Komponenten. Die Prüfung umfasste beide SBOM-Formate und die Zuordnung
der Store-Pfade aus einer synthetischen Map. Die gesonderten
[Gegenbeispiele](../test/resolve/pnpm-contexts.test.ts) prüfen außerdem
einen falschen Store-Pfad, fehlende Lizenzen und transitive Varianten.

Als zusätzlicher Kontrollversuch erzeugt
`node scripts/check-pnpm-contexts.mjs` nach `npm run build` 240
synthetische Lockdateien (Startwert 1581256823). Der
[Generator](../scripts/check-pnpm-contexts.mjs) durchläuft die
vorgegebenen Einzelkanten unabhängig vom Parser. Er vergleicht den
erwarteten Gesamtgraphen und die Sicht jedes Mitglieds mit und ohne
Entwicklungsabhängigkeiten. Der Ausgangsstand 1.1.0 scheiterte am
Vergleich der erreichbaren Pakete. Beim neuen Stand stimmten 1.640
Workspace-Auswahlen mit insgesamt 11.755 Komponenteneinstufungen und
33.044 ausgehenden Kanten überein. Das sind konstruierte
Regressionsfälle. Sie messen weder die Häufigkeit des Fehlers in
realen Projekten noch die Genauigkeit der Artefakterkennung.

### Lokale pnpm-Überschreibungen und Patches

Am 28.12.2026 (UTC) wurden neun temporäre Projekte mit pnpm 10.18.0
erzeugt. Zwei Anwendungen verwendeten denselben Workspace. Eine davon
forderte `debug@4.3.7` an. Die Versuche variierten dessen Abhängigkeit
von `ms`. Die Grundform wurde mit einem lokalen Link, einem Ziel außerhalb
der Importer, einem fehlenden Ziel, einem Entwicklungszweig, einem
Patch, einer Verzeichniskopie, einer anderen Registry-Version und einer
zusätzlichen Workspace-Anforderung verglichen.

Für sechs Varianten wurden die Installationen mit `--frozen-lockfile`,
`--ignore-scripts` und `--ignore-pnpmfile` vorgenommen. Der erste
Offline-Versuch scheiterte an fehlenden Paketen im lokalen Speicher.
Nach dem Abruf der fehlenden Archive wurden die tatsächlichen
Linkziele und die Manifestversionen geprüft. Der eigene Patch legte
eine Markierungsdatei an. Der absichtlich fehlende Link blieb defekt.
Die drei weiteren Varianten dienten nur der Prüfung der Lockdateien.

Die erste Auswertung ließ die Kante von `debug` zum verknüpften
Workspace weg. Bei einer Kopie desselben Mitglieds enthielt die
CycloneDX-Ausgabe zwei identische Referenzen und ließ sich nicht
wieder einlesen. Beim gepatchten Paket fehlte der Hinweis auf die
Änderung. Nach der Korrektur folgte die Auswahl der Anwendung dem
erwarteten Ziel und dessen Abhängigkeiten. Das andere Mitglied
erhielt keinen fremden Hinweis. Für die neun Projekte ließen sich
die Gesamtansicht und die beiden Anwendungsansichten in CycloneDX
und SPDX wieder einlesen (54 Dokumente). Für die vier nutzbaren
Installationspfade innerhalb des erfassten Graphen wurden zusätzlich
synthetische Map-Zuordnungen mit dem tatsächlichen Ziel verglichen.

Die [Regressionstests](../test/resolve/pnpm-overrides.test.ts)
verwenden gekürzte lokale Beispiele. Eine weitere Gegenprobe
tauscht den angeforderten Patch-Hash aus. Die zunächst beobachtete
ersatzweise Zuordnung zum einzigen vorhandenen Snapshot ist damit
reproduzierbar. Die korrigierte Fassung meldet die offene Kante.
Es wurde keine Wirkung eines Patches auf Sicherheitslücken bewertet.

### Paketaliase und getrennt verwahrte Source Maps

Am 27. und 28.12.2026 (UTC) entstanden je Lauf aus einem weiteren Kontrollprojekt
16 Builds mit Vite, esbuild, Rollup und Webpack. Für jeden Bundler
wurde je eine konstruierte Lockdatei im Format von npm, pnpm, Yarn
Classic und Yarn Berry verwendet. Die installierten Dateien und die
Verzeichnisstruktur blieben gleich. Dadurch lässt sich der Einfluss
der Lockdatei eingrenzen. Die zuvor beschriebenen Versuche mit echten
Paketmanagern prüfen andere Aspekte der Installation.

Von sieben Kandidaten je Build enthalten die ausgelieferten Chunks
vier markierte Paketversionen. Dazu gehören zwei direkt über Aliase
importierte Versionen desselben Pakets (davon eine dynamisch geladen),
eine weitere transitive Version und deren Importeur. Ein ungenutzter
Import, ein externer Verweis und ein Entwicklungswerkzeug liefern
keinen Marker. Im [Versuchsprogramm](lab/alias-matrix.mjs) wird das
Orakel vor und nach den Eingriffen an den erzeugten Chunks geprüft.
Das Programm führt den erzeugten JavaScript-Code nicht aus.

Die drei Bestätigungsspalten beziehen sich jeweils auf die 64
tatsächlich enthaltenen Instanzen und etwaige zusätzliche Treffer.
„Ungeklärt“ zählt alle offenen Lieferentscheidungen unter den 112
Kandidaten, also auch nicht enthaltene Instanzen ohne Ausschlussbeleg.
„Versionskonflikte“ zählt Hinweise mit dem Code `source-version-conflict`.

| Modus | Richtig bestätigt | Falsch bestätigt | Enthalten, nicht bestätigt | Ungeklärt | Versionskonflikte | Geprüfte SBOMs |
|---|---:|---:|---:|---:|---:|---:|
| Mitgeliefert | 46 | 0 | 18 | 66 | 0 | 64 |
| Ohne Maps | 0 | 0 | 64 | 112 | 0 | 64 |
| Private Maps | 46 | 0 | 18 | 66 | 0 | 64 |
| Mit lokalem Vergleich | 52 | 0 | 12 | 60 | 0 | 64 |
| Eine Kopie fehlt | 46 | 0 | 18 | 66 | 0 | 64 |
| Vertauschter Quelltext | 44 | 0 | 20 | 68 | 8 | 64 |

Die relativen Pfade der privaten Maps entsprachen denen im Artefakt.
Der zusätzliche lokale Dateivergleich lieferte bei esbuild und Rollup
je drei weitere richtige Bestätigungen. Nach Entfernen der Quelldatei
des ungenutzten Alias entfiel dieser Gewinn. Ein Vergleich allein mit
den noch auffindbaren Kopien wäre kein Eindeutigkeitsnachweis.

Ein früher Versuch hatte bei widersprüchlichem Quelltext eine falsche
Version bestätigt. Der letzte Kontrollschritt ersetzt daher, soweit
vorhanden, den eingebetteten Text der transitiven Version 3.1.0 durch
den der Version 0.9.0. Bei zwölf der 16 Builds war die Ersetzung
möglich. Acht ergaben einen Versionskonflikt. In den vier Vite-Maps
fehlten für diesen Eintrag ausgewertete Positionen. Bei Webpack gab
es keinen passenden Eintrag. Keines der sechs Verfahren erklärte
eine ungeklärte Instanz für ausgeschlossen.

Bei der ersten Linux-Gegenprobe stimmten die Bestätigungen mit denen
auf macOS überein. Unter macOS fehlten jedoch in drei Webpack-Fällen
je zwei Hinweise auf Mehrdeutigkeit pro Variante. Ursache war das
Entfernen eines logischen Verzeichnispfads aus einem physischen Pfad
im Testaufbau. So entstand der falsche Präfix `/privatenode_modules`.
Bei Verwendung des physischen temporären Verzeichnisses blieben die
Modulnamen erhalten. Eine zusätzliche Prüfung fordert beide Webpack-
Beobachtungen unabhängig von der Versionsentscheidung.

Nach der Korrektur stimmten die Fallwerte zwischen zwei Läufen auf
macOS (Node 26.15.1) und je einem Lauf in Debian (Node 22.23.2)
und Alpine (Node 24.21.0) überein. Verglichen wurden unter anderem
auch die Hinweisarten und ihre Anzahl, die Lockdatei-Prüfsummen und
die Zahl der tatsächlich vorgenommenen Ersetzungen. Das
[Messprotokoll](qa/alias-matrix.json) hält einen macOS-Lauf fest.
Pro Analyse wurden die aufgelöste und die bestätigte Menge jeweils
in CycloneDX und SPDX wieder eingelesen und gegen die Analyse und
das Artefakt geprüft. Das ergibt 384 Prüfungen pro Durchlauf.
Der gezielt konstruierte Fehlerfall ist ein Regressionstest. Er
liefert keine unabhängige Schätzung der Trefferquote im Einsatz.

## Wiederholung mit den bekannten Testprojekten

Der Lauf nutzte Node 26.15.1 unter macOS auf einem Apple M4 Pro.
Vite, esbuild, Rollup und Webpack erzeugten die synthetischen
Laborprojekte. Es wurde kein Quellcode eines fremden Zielprojekts
ausgeführt. Die [Fallübersicht](qa/regression.json) enthält getrennte
Prüfsummen für die ursprüngliche und die erneut eingesetzte Engine,
die wiederholten Messreihen und die abweichenden Fälle.

| Datensatz | Fälle | Gleiche Eingabehashes | Fall-Methoden-Paare | Identische Entscheidungen | Stabile Dreiergruppen | Identische Analysehashes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Entwicklung | 44 | 44 | 228 | 228 | 228 | 162 |
| Validierung | 100 | 93 | 524 | 524 | 524 | 403 |

Die 2.256 Einzelmessungen umfassen A bis D, D+ und die zusätzlichen
Vollständigkeitsversuche. Die 48 Integrationsfälle führten zu 384
Schemaprüfungen. Auch die Gegenproben mit identischen Modulbytes und
ausgetauschten Ausgaben sowie der Größenversuch mit 64, 512 und 2.048
Komponenten liefen erneut.

Zur Klärung der 187 abweichenden Analysehashes wurden die neu erzeugten
Eingaben zusätzlich mit dem gebauten Stand 1.1.0 ausgewertet. Für jede
Gruppe wurde die aktuelle Ausgabe erneut gegen den gemessenen Hash
geprüft. Danach wurde nur der ergänzte Unsicherheitshinweis zur
Namenszuordnung externer Imports aus den beiden Ausgaben entfernt und
die restliche Struktur verglichen. 163 Abweichungen betrafen allein
den Hinweis, sieben allein veränderte Eingaben und 17 beides.
Die Hashgleichheit einer Dreiergruppe bezieht sich auf feste Eingaben.
Zwei getrennte Builds lieferten nur in 36 von 48 Fällen identische
Nutzlasten. Die Paketentscheidungen der fünf Hauptmethoden stimmten
auch in den 48 Wiederholungsbuilds überein.

Für eine zusätzliche Kompatibilitätsprüfung am 28.12.2026 (UTC)
wurden auf denselben Eingaben je Stand 752 Analysen serialisiert
und mit dem neuen Leser wieder eingelesen. Der Vergleich mit sich
selbst ergab keine Änderungen. Die Zuordnung zu den Ausgabedateien
blieb erhalten. Für jede Analyse wurden die aufgelöste und die
bestätigte Menge jeweils in CycloneDX 1.6, CycloneDX 1.7 und SPDX 2.3
ausgegeben. Der neue Leser verarbeitete alle 4.512 Dokumente von
1.1.0 und alle 4.512 Dokumente des Entwicklungsstands. Geprüft wurden
Paketnamen und Versionen einschließlich ihrer Häufigkeiten, das
Produkt, die Inventarbindung und die Herkunftsangaben je Installation.
Dies ist eine Leserprüfung. Die gesonderten 384 Schemaprüfungen
beziehen sich auf die oben genannten Integrationsfälle.

Die Fehlergrenzen bleiben relevant. Im bekannten Validierungssatz
meldete D+ wie zuvor sechs falsche positive Vorhersagen, darunter vier
falsche Bestätigungen. Diese betrafen `facade-bridge` in esbuild-Varianten.
Eine Ausgabezuordnung zu einer Re-Export-Fassade kann erzeugten
Adaptercode beschreiben. Eine Sonderregel für diesen Paketnamen wurde
verworfen. Die [Grenzen der Studie](LIMITATIONS.md) gelten weiter.

## Zusatzversuch mit reinen ESM-Re-Exporten

Nach Kenntnis des Fehlers wurde eine optionale Regel entwickelt.
Die Frage war, ob die Positionen einer durchgehend weiterleitenden
Quelldatei als schwacher Beleg behandelt werden können, ohne einen
eigenständigen Beitrag desselben Pakets zu verlieren. Die Regel liest
nur die unmittelbar eingebetteten Texte. Sie erkennt eine eng begrenzte
Folge direkter ESM-Re-Exporte und benötigt keine Paketnamen oder festen
Grenzwerte für die Menge des erzeugten Codes. Die Zuordnung zu einem
Build bleibt erhalten. Die Regel macht aus der Beobachtung keinen
Ausschluss.

[Versuchsprogramm](lab/reexports.mjs) und [Messprotokoll](qa/reexports.json)
trennen die bekannten Sätze von einem selbst entworfenen Kontrollprojekt
mit neuen Paketnamen, einer reinen Fassade, einem Modul mit eigenem Wert
und Re-Export sowie einem nachgeladenen Chunk. Alle vier Bundler erzeugten
die Kontrollvarianten. Die Bezeichnung „Validierung“ kennzeichnet hier
den ursprünglichen Satz. Er war bei Entwicklung der Zusatzregel bekannt.
Auch die konstruierten Kontrollen sind keine unabhängige Validierung.

| Satz | Modus | Fälle | Richtig positiv | Falsch positiv | Falsch negativ | Bestätigt | Davon falsch | Auslieferung offen | F1 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Entwicklung | D+ | 44 | 155 | 0 | 65 | 127 | 0 | 269 | 0,8267 |
| Entwicklung | D+ mit Prüfung | 44 | 155 | 0 | 65 | 127 | 0 | 269 | 0,8267 |
| Validierung | D+ | 100 | 322 | 6 | 106 | 271 | 4 | 501 | 0,8519 |
| Validierung | D+ mit Prüfung | 100 | 322 | 5 | 106 | 267 | 0 | 505 | 0,8530 |
| Kontrolle | D+ | 28 | 80 | 6 | 32 | 66 | 4 | 74 | 0,8081 |
| Kontrolle | D+ mit Prüfung | 28 | 80 | 5 | 32 | 62 | 0 | 78 | 0,8122 |

Die 172 Paare verwendeten je dieselben Eingaben. Das Standardergebnis
wurde in jedem Paar per Hash und Entscheidung mit dem ursprünglichen
Messprogramm für D+ auf dem jetzigen Entwicklungsstand verglichen.
Eine zweite Auswertung mit Prüfung ergab jeweils denselben Analysehash.
Pro betroffenem Projekt änderten sich vier Sichten auf denselben
esbuild-Mechanismus. In drei davon bleibt eine positive Vorhersage
aufgrund der Build-Metadaten bestehen. Nur in der Sicht mit Maps allein
entfällt sie. Die fünf übrigen falsch positiven Vorhersagen des
Validierungssatzes erklären den kleinen Unterschied im F1-Wert.

**Gezielte Gegenprobe mit veralteter Map.** Für das minifizierte
esbuild-Kontrollprojekt wurde nur der eingebettete Text von
`mixed-entry@2.0.0` im Arbeitsspeicher durch den reinen Re-Export ersetzt.
Die Nutzlast und die Positionen blieben erhalten. Der eigene Testwert
steckte weiterhin in der Ausgabedatei. Die Zusatzregel nahm auch für
dieses Paket die richtige Bestätigung zurück. Deshalb ist die Prüfung
optional. Die Daten belegen keine allgemeine Fehlerfreiheit. Der
Sonderfall ist separat im Messprotokoll unter `staleMap` dokumentiert.

### Wiederholung

Für den aktuellen Quellstand im Projektverzeichnis ausführen. Die
separaten Laborabhängigkeiten und Node-Voraussetzungen sind in der
[Methodik](METHODOLOGY.md) beschrieben.

```sh
npm ci --ignore-scripts
npm --prefix research/lab ci --ignore-scripts
npm run build
node research/lab/integration.mjs
node research/lab/controls.mjs
node research/lab/scale.mjs
node research/lab/study.mjs development
node research/lab/verify.mjs development
node research/lab/study.mjs validation
node research/lab/verify.mjs validation
node research/lab/replication.mjs --regression
node research/lab/reexports.mjs
```

Der unveränderte Replikationsmodus ohne `--regression` bricht bei
anderem Methodenhash ab. Das wurde als Negativkontrolle geprüft.
Das Archiv unter `research/data` blieb unverändert. Die neuen
Einzelmessungen und generierten Projekte liegen nach einem Durchlauf
im ignorierten Verzeichnis `research/lab/out`. Die eingecheckte
Fallübersicht enthält keine vollständige Kopie dieser Projekte.

## Zusätzliche Prüfung einzelner Ausgabedateien

Für vier weitere Projekte wurden die Entscheidungen erstmals auch je
JavaScript-Datei mit den Sollwerten verglichen. Der [gesonderte
Bericht](QA_CHUNKS.md) trennt den vorab festgelegten Lauf von einer
nachfolgenden Änderung der Re-Export-Prüfung. Das Weiterreichen eines
statischen Imports durch einen separaten benannten Export erwies sich
im ersten Lauf als weitere Fehlerquelle. Die Auswertung dieses
Fehlers fließt nicht in die Zahlen des ersten Laufs ein.

## Laufzeit und Speicher

Das [Messprogramm](../scripts/benchmark.mjs) lief mit identischem
Quelltext in beiden Ständen. Für jede Zeile und jeden Stand wurden fünf
frische Prozesse gestartet. Die [Ausgangswerte](qa/benchmark-baseline.json)
und die [neuen Messwerte](qa/benchmark-current.json) enthalten Einzelwerte,
Zeitpunkte, Plattform und SHA-256 der verwendeten JavaScript-Dateien.
Alle zehn Ergebnisprüfsummen stimmten zwischen den Ständen überein.

| Aufgabe | Median 1.1.0 in ms | Median neu in ms | RSS 1.1.0 in MiB | RSS neu in MiB |
| --- | ---: | ---: | ---: | ---: |
| 1.500 getrennte Maps | 261,17 | 21,13 | 84,41 | 88,23 |
| 350.000 Segmente auf einer Zeile | 26,38 | 16,08 | 88,95 | 89,33 |
| 16.384 Module eines Pakets | 100,71 | 47,22 | 119,47 | 103,22 |
| Abhängigkeitskette mit 3.000 Knoten | 21,09 | 2,02 | 176,30 | 83,20 |
| 1.600 VEX-Zuordnungen in umgekehrter Reihenfolge | 232,05 | 2,46 | 79,91 | 76,09 |
| Yarn Classic mit 6.000 Entwicklungsabhängigkeiten | 66,93 | 13,85 | 145,44 | 93,88 |
| 2.000 kleine Dateien analysieren | 148,60 | 71,73 | 95,11 | 99,47 |
| 2.000 kleine Dateien verifizieren | 137,24 | 63,31 | 83,22 | 87,34 |
| 6 × 32 MiB Binärdateien analysieren | 137,36 | 102,77 | 268,33 | 76,42 |
| 6 × 32 MiB Binärdateien verifizieren | 126,71 | 98,16 | 266,97 | 75,42 |

Bei den ersten sechs Zeilen beginnt die Zeitnahme nach der Erzeugung
der Eingaben. Der Modulversuch permutiert die Dateinamen deterministisch.
Für die Sortierung der Belege wurde dieselbe JSON-Darstellung zuvor
bei jedem Vergleich neu erzeugt. Nun wird jeder Sortierschlüssel einmal
gebildet. Der Test prüft die Zahl der unterschiedlichen Module und die
Prüfsumme der gesamten Analyse einschließlich der Belegreihenfolge.
Die Yarn-Probe ermittelt die einzige Produktionskomponente
und deren Lizenz. Die 6.000 Entwicklungsabhängigkeiten stehen in der
Lockdatei, sind aber nicht installiert. Die CLI-Messung umfasst auch das Laden des Programms und
Dateizugriffe. RSS ist der Median der bisherigen Spitzenwerte des
gesamten jeweiligen Prozesses einschließlich Vorbereitung. Indexe
und paralleles Lesen erhöhten den Speicherbedarf in einigen Fällen.
Die Binärdateien wurden per `truncate` als dünn belegte Dateien erzeugt.
Die Ergebnisse hängen unter anderem von Dateisystem, Cache und
Rechnerlast ab. Sie erlauben keine Hochrechnung auf andere Projekte.

Die folgende Prüfung berechnet beide Mediane aus den Einzelwerten und
vergleicht die Ergebnisprüfsummen.

```sh
node scripts/benchmark.mjs --compare research/qa/benchmark-baseline.json research/qa/benchmark-current.json
```

## Weitere Gegenproben vom 28.12.2026 (UTC)

### Mehrere Dateien pro Webpack-Chunk

Bisher enthielten die Chunk-Versuche vor allem JavaScript. Bei der
Durchsicht des Webpack-Adapters fiel auf, dass jedes Mitglied eines
Chunks allen Dateien des Chunks zugeschrieben wurde. Eine künstliche
Statistik mit zwei Ausgaben und einer verkürzten Quellpfadangabe führte
zusätzlich dazu, dass die Zuordnung zu einer konkreten Paketversion auf
der angenommenen Dateizuordnung beruhte. Die [Regressionstests](../test/build/webpack-files.test.ts)
prüfen diese Verkettung und widersprüchliche Dateilisten.

Als Gegenprobe wurde eine eigene Anwendung mit zwei JavaScript- und
zwei CSS-Paketen sowie einem dynamischen Import erzeugt. Webpack 5.114.4
mit `experiments.css` erstellte zwei Chunks mit jeweils einer JavaScript-
und einer CSS-Datei. In allen acht Kombinationen aus Minimierung,
Modulverkettung und Source Maps wurde für jede Datei genau ein Marker
verlangt. Die Anwendung wurde nicht ausgeführt. Die Prüfsummen aller
32 Nutzdateien und ihre Sollzuordnungen waren im
[Ausgangslauf](qa/webpack-multifile-baseline.json) und in der
[Wiederholung](qa/webpack-multifile.json) identisch. Beide Läufe
verwendeten Node 26.15.1 unter macOS arm64. Die Regel war bei dieser
gezielten Nachprüfung bereits bekannt.

| Zuordnungen von Paket zu Datei über acht Builds | 1.1.0 | Nachprüfung |
| --- | ---: | ---: |
| Richtige Bestätigungen durch Maps | 16 | 16 |
| Falsche Bestätigungen durch Maps | 0 | 0 |
| Richtige Zuordnungen nur aus Build-Metadaten | 16 | 0 |
| Falsche Zuordnungen nur aus Build-Metadaten | 32 | 0 |
| Offene Kandidaten innerhalb eines Chunks | 0 | 48 |

Die Paketbeteiligung am Build blieb in allen 32 Fällen erkennbar. Auf
Dateiebene führt die konservative Regel ohne Maps auch zum Verlust von
16 zuvor zutreffenden Hinweisen. Eine Bewertung, die Build-Hinweise und
Bestätigungen gemeinsam als positive Entscheidungen zählt, muss diesen
Recall-Verlust einbeziehen. Die 32 falschen Dateihinweise waren keine
32 falschen Artefaktbestätigungen. Die Dateiendung allein reicht nicht
aus, um aus beliebigen Loadern den Ausgabetyp abzuleiten. Offen bleibt,
welche Typangaben verschiedener Webpack-Konfigurationen eine engere
Eingrenzung erlauben.

Zur Wiederholung nach `npm run build` und Installation der gesperrten
Laborabhängigkeiten dient `node research/lab/webpack-multifile.mjs --check`.
Der [Versuch](lab/webpack-multifile.mjs) legt die Rohwerte unter
`research/lab/out/webpack-multifile.json` ab. Für 1.1.0 wurde dasselbe
Skript mit dem gebauten Ausgangsstand ohne `--check` ausgeführt.

### Identische Paketversionen mit unterschiedlichen Angaben

Bei gleicher Zahl von Installationen und identischen Gesamtmengen konnte
sich die Verteilung einzelner Angaben unbemerkt ändern. Der
[Generator](../scripts/check-sbom-copies.mjs) erzeugt 10.000 Paare mit
je 3 bis 12 Kopien einer Version und zwei möglichen Zielpaketen. Die
Sollwerte werden aus den erzeugten Tupeln berechnet. 2.000 Paare dienen
ausschließlich als Reihenfolgekontrolle mit umbenannten lokalen Referenzen.
In beiden Richtungen wurden 12.862 erwartete Kategorieänderungen pro
Richtung richtig erkannt. Ein Vorlauf mit 1.1.0 übersah in Vorwärtsrichtung
11.045 dieser Änderungen. Die Daten sind gezielt auf gleiche Gesamtmengen
zugeschnitten. Die Zahlen sind keine Fehlerrate für reale Lieferungen.
Der Vergleich berücksichtigt Lizenz, Prüfsummen und Beziehungen getrennt.
Bei geänderter Kopienzahl wird daraus keine eindeutige Paarung einzelner
Installationen abgeleitet.

### Verschobene Builds und widersprüchliche Modulpfade

Bei mehreren Versionen von `ms` wurde ein absoluter Pfad außerhalb des
bekannten Projektverzeichnisses auf `node_modules/ms/index.js` gekürzt.
So erschien eine fremde Installation als lokale Installation an der
Projektwurzel. Fünf nachgestellte Pfadvarianten bestätigten diesen
Fehler, darunter eine Windows-Laufwerksangabe und ein Datei-URL. Die
neue Zuordnung bewahrt die fehlende Verankerung. Ein vollständiger,
eindeutiger Pfad innerhalb einer verschachtelten Installation kann noch
eine schwächere Zuordnung liefern. Ein vorliegender Installationspfad im
selben Ausgabeobjekt kann die gekürzte Angabe ergänzen.

Der erste Versuch verursachte im erneuten Abgleich der 752 bekannten
Fall-Verfahrens-Paare drei abweichende Vorhersagen. Bei
`validation-interop/rollup/conflict` meldeten B, D und D+ nun
`common-reader@2.9.0` als Build-Beitrag. Der absolute CommonJS-Bezeichner
und der relative Pfad waren nach der Zuordnung zur selben Installation
noch immer verschieden. Dadurch traf der künstliche Widerspruch mit
null Bytes nur einen der beiden Belege. Die Korrektur vergleicht beide
Schreibweisen erst **nach** der Identifikation und innerhalb derselben
Ausgabedatei. Damit stimmten die 752 Entscheidungen wieder überein.
Im Zwischenvergleich blieben sechs geänderte Evidenzdarstellungen für
`partial` und `conflict` sowie 16 geänderte Erläuterungen zum nicht
abgeschlossenen Inventar. Dieser Abgleich verwendet bekannte Testfälle
und dient als Regressionstest. Die fünf Pfadformen sind Beispiele, keine
Messungen auf fünf Betriebssystemen.

### Kodierung, Dateigrenzen und fehlende Prüfdaten

Die bisherige Base64-Dekodierung akzeptierte zusätzliche Zeichen und
nicht verwendete Bits mit gesetztem Wert. Ersatzzeichen beim Lesen
ungültiger UTF-8-Folgen konnten einen formal auswertbaren Nachweis aus
beschädigten Daten erzeugen. Die ursprüngliche Fassung verfehlte 13 der
19 Fälle in [map-encoding.test.ts](../test/build/map-encoding.test.ts).
Eine ergänzende lokale Gegenprobe verglich den Decoder mit Dekodierung
und kanonischer Neukodierung durch Node.js. Die 287.872 Eingaben umfassten
alle 65.536 Zwei-Byte-Werte mit und ohne Padding und systematisch
abgewandelte Endgruppen. Alle 144.424 akzeptierten und 143.448 verworfenen
Fälle entsprachen dem Vergleich. Das prüft die Kodierung, nicht die
inhaltliche Korrektheit einer Map.

Echte Dateien prüften die Größenbegrenzung bei 64 MiB plus ein Byte und
die gemeinsame Grenze bei vier Dateien zu je 64 MiB plus einem Byte in
einer fünften Datei. Ein Baum mit 64 Ebenen wurde akzeptiert, eine
weitere Ebene abgelehnt. Ein Offline-Lauf mit `npm-vulnerable` ergab
zunächst trotz übersprungener Abfrage einen positiven Readiness-Punkt
`unresolved` im HTML. Nach der Korrektur bleiben `maintenance` und
`unresolved` für diesen Lauf nicht bewertbar. Die Prüfung umfasst keine
Aussage zur rechtlichen Konformität.

### CSS-Beiträge bei esbuild

Ein selbst erstelltes Projekt importiert aus JavaScript ein Stylesheet
des Pakets `theme`. In allen vier Builds mit esbuild 0.28.2 (Minifizierung
und Maps jeweils an und aus) stand für dieses Modul im JavaScript-Output
`bytesInOutput: 0`. Im CSS-Output standen positive Beiträge. Der Sollwert
stammt aus einer eindeutigen Zeichenfolge in der erzeugten CSS-Datei,
unabhängig von der Metadatenzuordnung. Kein Anwendungscode wurde ausgeführt.

Aus den vier Builds entstanden jeweils sieben Varianten. Zum Original
kamen gezielte Auslassungen des CSS-Beitrags, des Verweises, des gesamten
CSS-Ausgabeeintrags, ein falscher Verweis sowie zwei Varianten mit nur
JavaScript im Ziel. In allen Fällen wurde Vollständigkeit angefordert.
Die 28 Fälle sind korrelierte Gegenproben. Die verglichenen Dateihashes,
Sollwerte und die Byteangaben aus den Originalexporten stimmen zwischen
[1.1.0](qa/esbuild-css-baseline.json) und [Nachprüfung](qa/esbuild-css.json)
überein.

In sechs der 20 Fälle mit sichtbarem CSS-Marker wies 1.1.0 das Paket
fälschlich als ausgeschlossen aus. Alle sechs Fälle betrafen veränderte
Metadaten ohne Maps. Der Zwischenstand vor der Korrektur reproduzierte
dies. Nach der Korrektur entfielen diese sechs Fehler. Die zehn
Bestätigungen mit Maps und zwei positiven Build-Zuordnungen blieben
erhalten. Bei acht weiteren Varianten enthielt der ausgewählte Baum
wirklich kein CSS. Auch diese acht bisherigen Ausschlüsse blieben jetzt
offen, weil die Null nur den JavaScript-Beitrag betraf. Damit steigt
die Zahl der Fälle mit Zustand `UNKNOWN` von zwei auf 16.

Ein zusätzlicher synthetischer Test wies noch einen Fehler nach. Eine
Null in einer anderen CSS-Datei ersetzte zunächst die fehlende Angabe
für das verknüpfte Stylesheet. Die Auswertung berücksichtigt deshalb
das konkrete Ziel von `cssBundle`. Eine explizite Null im passenden
Stylesheet bei sonst vollständigem Export bleibt ein positiver Test
für die Ausschlussregel. Benutzerdefinierte Loader und Dateiendungen
sind durch diesen Versuch nicht abgedeckt. Wiederholung nach dem Build
mit `node research/lab/esbuild-css.mjs --check`.

### Verlust des Nachweises für eine einzelne Datei

[Der Versuch](lab/output-loss.mjs) erzeugt je zwei Builds pro Bundler
(mit und ohne Minifizierung). Zwei verschiedene Module einer Paketversion
hinterlassen unterscheidbare Zeichenfolgen im Start- und im nachgeladenen
Chunk. Aus der privaten Map-Sammlung wurde für jeden Vergleich genau
eine Map entfernt und für die Gegenrichtung wiederhergestellt.
Die ausgelieferten Dateien blieben in allen 16 Vergleichen bytegleich.

In [allen 16 Fällen](qa/output-loss.json) blieb die Paketversion in der
jeweils anderen Datei bestätigt. Die bisherige Regel `--fail-on lost`
löste daher erwartungsgemäß nie aus. `--fail-on-output-loss` erkannte
alle 16 verlorenen Einzelnachweise und meldete in der Gegenrichtung
keinen Verlust. In zwölf Fällen blieb ein positiver Build-Beleg für die
betroffene Datei. Bei Vite blieben zwei Zuordnungen unklar und zwei
Dateien ohne Zuordnung. Der Versuch belegt die Erkennung verlorener
Evidenz bei unverändertem Dateipfad. Er untersucht weder Umbenennungen
noch eine tatsächliche Entfernung ausführbaren Codes. Wiederholung mit
`node research/lab/output-loss.mjs --check`.

Beim Vergleich des [ersten Laufs](qa/output-loss-initial.json) mit der
Wiederholung stimmten die sechs Builds von esbuild, Rollup und Webpack
jeweils im Artefakthash überein. Bei beiden Vite-Builds änderten sich
Hash und Dateinamen zwischen den Läufen. Das betrifft vier der 16
Vergleiche. Die Entscheidungen nach Bundler, Minifizierung und Rolle des
Chunks blieben gleich. Die Unverändertheit der Dateien bezieht sich
auf jedes einzelne Vorher-Nachher-Paar. Die Skripte und Eingaben der
Vergleichsfunktion waren gleich. Dazwischen änderte sich die Analyse
für esbuild-CSS. Der Versuch trennt die Ursachen der abweichenden
Vite-Ausgaben nicht.

### Verweise und reine Lizenzkommentare in Source Maps

Ein lokaler Versuch mit einem externen `sourceMappingURL` und einer
unpassenden, aber gleichnamigen Map im Auslieferungsverzeichnis ergab
eine falsche Bestätigung, sobald eine weitere Kommentarzeile hinter dem
Verweis stand. Der umgekehrte Versuch mit einer gültig verknüpften
privaten Map verlor den Nachweis. Von 20 gezielten neuen Tests scheiterten
vor der Änderung 16. Die Erkennung sucht vom Ende her über nachfolgende
Kommentare hinweg. Der erste Entwurf prüfte jedes Zeichen einer langen
Zeile mit einem regulären Ausdruck. Eine vorübergehende lokale Messreihe
mit einer einzelnen künstlichen Zeile von acht MiB ergab dafür rund 76 ms
im Median von fünf Aufrufen. Die Suche in wachsenden Textabschnitten
benötigte zuletzt rund 3 ms, die bisherige einfachere Suche rund 5 ms.
Bei 50.000 nachgestellten Kommentarzeilen stieg der Aufwand von rund
einer auf sechs Millisekunden. Die bisherige Suche fand den gewünschten
Verweis dort nicht. Diese isolierten Diagnosewerte sind keine Messung
der gesamten CLI. Das Vorgehen orientiert sich an der
[Verknüpfung nach ECMA-426](https://tc39.es/ecma426/#sec-linking-generated-code).
Es ersetzt keinen vollständigen JavaScript-Parser.

Eine Vorprobe aus 24 Builds zeigte daneben ein Problem bei Webpack.
In einem unminifizierten Build enthielt eine Paketdatei ausschließlich
einen Lizenzkommentar. Seine Position war die einzige Zuordnung in der
Map. Der Bericht zählte sie als Modulcode. Der erste Anlauf der Vorprobe
endete vor Webpack wegen einer fehlenden Liste externer Abhängigkeiten
im Hilfsskript. Die wiederholte Vorprobe setzte diese Liste explizit.

Die anschließende [Kontrollreihe](lab/notices.mjs) umfasst 32 echte
Builds mit vier Bundlern, zwei Minifizierungsstufen und vier Varianten.
Die ersten beiden enthalten nur einen ein- oder mehrzeiligen Hinweis.
Die weiteren enthalten einen unbenutzten Export oder einen Aufruf mit
einer zweiten, nur im Code vorkommenden Zeichenfolge. Diese zweite
Zeichenfolge im erzeugten JavaScript bestimmt den Sollwert. Insbesondere
blieb die unbenutzte Deklaration bei Webpack ohne Minifizierung sichtbar.
Je Build wurde die Map einmal unverändert und einmal ohne
`sourcesContent` ausgewertet. Das ergibt 64 miteinander verbundene
Messfälle.

Die [Ausgangsversion](qa/notices-baseline.json) bestätigte alle 18
positiven Fälle und vier der 46 negativen Fälle. Alle vier Fehler
betrafen die zwei reinen Hinweise bei Webpack ohne Minifizierung.
Die [Wiederholung](qa/notices.json) bestätigte dieselben 18 positiven
Fälle und keinen negativen Fall. Für die vier betroffenen Fälle blieben
`BUILD_INCLUDED` und die schwache Quellenangabe erhalten. Insgesamt
erreichten zehn negative Fälle einschließlich dieser vier den Zustand
`BUILD_INCLUDED`. Die Aussage gilt daher nur für Bestätigungen.
Die JavaScript-Hashes stimmten in 28 von 32 Builds überein. Bei den vier
unminifizierten Vite-Builds unterschieden sie sich. Beide Marker und
die Sollwerte waren jeweils gleich.

In der ersten Korrektur verdeckte ein kommentarähnliches Muster am
Anfang einer Zeile innerhalb einer mehrzeiligen JavaScript-Zeichenkette
den nachfolgenden Code. Zwei Gegenproben führten zu einer Begrenzung am
Template-Begrenzer. In diesem Zwischenstand blieben mehrdeutige
Zeichenketten und Kommentare nach dem ersten Token einer Zeile eine
Grenze der textuellen Prüfung.
Eine Codezuordnung beantwortet keine Frage zu Lizenzpflichten. Die
Reihe ist ein gezielter Nachtest nach Kenntnis des Fehlers. Wiederholung
mit `node research/lab/notices.mjs --check`.

### Eingabegrenzen und Pfadkosten

Beim Überschreiten der Gesamtgrenze wurden bereits Dateien geöffnet.
Vier gezielte Tests blockierten jeden solchen Zugriff bei einer Eingabe
von vier mal 64 MiB plus einem Byte. Sie schlugen zunächst für die
Verifikation, die Analyse, separat benannte Maps und den Map-Spiegel
fehl. Ein weiterer Test kombinierte externe Maps mit dem Spiegel und
blockierte auch den Zugriff auf das ausgelieferte JavaScript. Diese
fünf Fälle erkennen die Überschreitung nun vor dem ersten Öffnen der
betroffenen Nutzdaten. Der Zugriff auf Manifest und Lockfile erfolgt
gesondert. Ein Test mit Austausch einer Datei nach dem ersten Lesen
zeigte außerdem zwei Lesegenerationen für eine Datei mit der Doppelrolle
Metadaten und gespiegelte Map. Beide Rollen teilen jetzt denselben Inhalt.

Die folgende lokale Diagnose vergleicht den unmittelbaren Zwischenstand
vor dieser Änderung mit der korrigierten Dateiverarbeitung. Sie verwendet
keinen eigenen Release als Basis. Auf dem Mac mit Node 26.15.1 liefen
fünf frische Prozesse je Variante und Fall in wechselnder Reihenfolge.
Die Zeit umfasst den direkten Aufruf von `measureArtifacts` oder
`loadBuildInput` nach dem Laden des Moduls. Angegeben sind die Mediane
der Laufzeit und des maximalen Prozess-RSS einschließlich Node. Die
temporären Vergleichskopien und das Messskript gehören nicht zum
archivierten Benchmark. Diese Werte dienen der Fehlersuche.

| Fall | vorher ms | danach ms | vorher MiB | danach MiB |
| --- | ---: | ---: | ---: | ---: |
| 2.000 Module in 4.008 Unterverzeichnissen | 194,4 | 114,9 | 87,2 | 115,6 |
| 1.500 Dateien in 150 Unterverzeichnissen | 49,6 | 39,9 | 78,4 | 79,4 |
| 2.000 kleine Dateien | 52,7 | 41,5 | 80,0 | 78,1 |
| 2.000 einzeln benannte Maps | 301,0 | 66,2 | 77,9 | 78,6 |
| dieselben Maps als Spiegel | 57,6 | 39,5 | 81,6 | 78,1 |
| sechs Dateien zu 32 MiB | 72,2 | 72,6 | 73,5 | 73,4 |
| 19.999 Dateieinträge | 429,8 | 478,0 | 150,5 | 108,8 |
| 50.000 Einträge, abgelehnt | 28,5 | 19,3 | 79,5 | 78,0 |
| Messung über 256 MiB, abgelehnt | 96,2 | 0,9 | 73,1 | 72,2 |
| einzeln benannte Maps über 256 MiB, abgelehnt | 35,4 | 2,5 | 328,4 | 72,3 |

Die größten Verzeichnisse enthielten Hardlinks. Die großen Dateien
wurden per `truncate` erzeugt. Die gültigen kleinen Maps bestanden aus
`{}` und prüften nur den Transport der Bytes, keine gültige
Source-Map-Struktur. Ein Zwischenlauf brach beim Vergleich der
serialisierten Ergebnisse ab, weil sich die Reihenfolge der Felder
einer gespiegelten Map geändert hatte. Der Strukturvergleich war für
alle 2.000 Einträge gleich. Die frühere Feldreihenfolge wurde
wiederhergestellt. Im letzten Vergleich stimmten alle Ergebnis-Hashes
bzw. alle vorgesehenen Fehler überein. Das begrenzte parallele Öffnen
vieler Verzeichnisse benötigte messbar mehr Speicher. Bei 19.999
Einträgen in einem Verzeichnis sank der Speicherbedarf auf Kosten der
Laufzeit. Daher ist keine allgemeine Beschleunigung ableitbar.

### Inline-Kommentare und Quellpositionen

Festlegung vom 28.12.2026 (UTC) vor der ersten Anwendung der
Erweiterungsfälle auf die Analyse-API. Im lokalen Vorversuch waren
bereits 1.491 konstruierte Beispiele bekannt. Die erste Fassung der
Texterkennung verfehlte bei 246 Beispielen mindestens eine
Nicht-Leerraumposition, vor allem bei Divisionen, regulären
Ausdrücken und verschachtelten Template-Strings. Nach Überarbeitung
stimmten die Positionen dieser bekannten Beispiele überein.
Für die Gegenprobe sind die Gruppen `operators`, `regex`, `literals`
und `styles` in [comment-positions.mjs](lab/comment-positions.mjs)
neu festgelegt. Die Fälle wurden von derselben Entwicklung erstellt.
Sie bilden keine unabhängige externe Stichprobe.

- SHA-256 des Prüfskripts vor dem ersten Lauf
  `afc3ebc2bcc73d71bc605094e184c1682334f790c29f5e0cd2abd8230e56dda2`
- SHA-256 von `src/core/build/payload.ts`
  `a3dbe693095ce354c541a11403ac697c1a52a0b0f049f89ed5211ad1d0a3695f`
- Engine-Fingerabdruck
  `060ec56dd32dca56b8bf59feb73cce3a005236572853de642db8515dba6af65b`

Acorn und PostCSS liefern Kommentargrenzen für selbst erzeugte
Ausschnitte. Pro UTF-16-Position außerhalb von Leerraum wird genau
ein Segment in der Map erzeugt. Eine Testkomponente bezeichnet
Kommentarstellen, eine zweite die übrigen Positionen. Gemessen
werden irrtümlich als Nutzcode gewertete Kommentarpositionen
(`credited`), verlorene übrige Positionen (`missed`) und die Zahl
der Beispiele mit mindestens einer Abweichung (`errors`). Ziel sind
jeweils null Abweichungen. Die Überprüfung gilt nur für die gewählten
Textformen. Es wird kein JavaScript aus den Beispielen ausgeführt.

[Erster Lauf](qa/comment-positions-first.json) und
[Wiederholung](qa/comment-positions.json) verwenden dasselbe Prüfskript,
dieselben Fälle und dieselben Referenzparser aus dem Labor-Lockfile.
Das Werkzeug wertet die Maps über die öffentliche API mit der Methode
`sourcemap` aus.

| Gruppe | Beispiele | Übrige Positionen | Kommentarpositionen | Fehlerhafte Beispiele zuerst | Nachtest |
|---|---:|---:|---:|---:|---:|
| Vorbekannte Fälle | 1.491 | 35.184 | 13.206 | 0 | 0 |
| Erweiterung | 852 | 24.324 | 8.582 | 60 | 0 |

Im ersten Erweiterungslauf wurden 696 Kommentarpositionen als Code
gezählt. Alle 60 Fehler traten bei Operatoren auf, etwa bei der
Division nach einem Aufruf, einem Klammerausdruck, einem
Postfix-Operator, einem Unicode-Bezeichner, einem Eigenschaftsnamen
oder einem Kommentar. Die erste Heuristik wertete den Divisionsstrich
dort als Beginn eines regulären Ausdrucks. Nach Prüfung des vorherigen
Tokens und der Klammern um Steuerbedingungen traf das Verfahren in
beiden Gruppen die Sollwerte. Keiner der beiden Läufe verlor übrige
Positionen. Der Nachtest beruht auf bekannten Fällen. Die Heuristik
ersetzt keinen vollständigen JavaScript-Parser. Insbesondere komplexe
Slash-Kontexte und tiefe Verschachtelung bleiben offen.

Eine ergänzende lokale Stichprobe über 916 erzeugte JS-Dateien aus
Entwicklung, Validierung, Integration, Kontrollen und Re-Export-Reihen
enthielt 797.582 UTF-16-Positionen außerhalb von Leerraum. Die
Klassifikation der 125.731 Kommentarpositionen und der übrigen
Positionen stimmte mit Acorn 8.19.2 überein. Unter 28.337 je Datei
eindeutigen zugeordneten Positionen außerhalb von Leerraum waren
536 Kommentarpositionen. Die Reihen enthalten wiederholte Builds.

Bei fünf Zeitmessungen nach zwei Aufwärmungen mit Node 26.15.1 auf
demselben Mac sank der Median der reinen Positionsprüfung einer
synthetischen Zeile mit 1.200.023 Zeichen, einer Zuordnung am Anfang
und einem Hinweis am Ende von 21,776 auf 0,297 ms. Der erste
Inline-Entwurf durchlief den gesamten Text auf der Suche nach dem
nächsten Kommentar. Die überarbeitete Prüfung sucht erst dann nach
Begrenzern von Literalen, wenn die nächste Zuordnung eine mögliche
Kommentarstelle erreicht. Gegenüber dem früheren reinen
Zeilenanfangsfilter (0,128 ms) bleibt Mehraufwand. Bei 31.250
aufeinanderfolgenden Aufrufen mit je einem Inline-Kommentar stieg der
Median von 3,427 auf 14,542 ms. Keine Aussage über die Laufzeit eines
vollständigen Scans.

#### Reale Builds mit Inline-Hinweisen

Ein lokaler Suchlauf mit 104 esbuild-Varianten enthielt acht falsche
Zuordnungen bei minifizierter Inline-Ausgabe. Für die dokumentierte
[Kontrollreihe](lab/inline-notices.mjs) kamen Zeichenketten mit
kommentarähnlichem Inhalt hinzu. In 144 Builds mit esbuild 0.28.2
wurden JS und CSS, lesbare und minifizierte Ausgabe, vier Einstellungen
für `legalComments` sowie unterschiedliche Kommentarformen kombiniert.
Die Sollwerte entstammen einem im erzeugten JS oder CSS geprüften
Nutzcode-Marker. Die Ausgabe des Werkzeugs bildet keinen Teil des
Sollwerts. Bei allen 144 Fällen waren die Hashes der Ausgabedateien
und Metadaten über die drei Stände gleich.

| Stand | Richtige Bestätigungen von 80 | Falsche Bestätigungen von 64 | Negative Fälle mit `BUILD_INCLUDED` bei kombinierter Methode |
|---|---:|---:|---:|
| [1.1.0](qa/inline-notices-baseline.json) | 80 | 16 | 0 |
| [Nur führende Hinweise](qa/inline-notices-leading.json) | 80 | 8 | 8 |
| [Zusätzlich Inline-Hinweise](qa/inline-notices.json) | 80 | 0 | 16 |

Die Bestätigungszahlen gelten jeweils für die reine Map- und die
kombinierte Methode. Die Metadaten können einen Beitrag in Bytes für
den Kommentar ausweisen. Darum bleiben in der letzten Reihe 16 Fälle
auf der Stufe `BUILD_INCLUDED`. Wer schon diese Stufe als positives
Ergebnis zählt, erhält weiterhin 16 falsch positive Fälle. Aus dem
Versuch folgt weder eine allgemeine Fehlerrate noch eine Aussage über
den Umgang mit Lizenzpflichten.

Wiederholung nach dem Build und der Installation der Labordependenzen
mit `node research/lab/inline-notices.mjs --check` und
`node research/lab/comment-positions.mjs --check`. Die Rohprotokolle
halten die jeweiligen Hashes der damals gemessenen Arbeitsstände fest.
Nicht jeder Zwischenstand existiert als eigener Commit.

### Auswahl der Map bei konkurrierenden Kommentaren

Am 28.12.2026 (UTC) wurde eine weitere Fehlerquelle untersucht. Die
Suche rückwärts vom Dateiende fand auch ein zweites `/*#` innerhalb
eines Lizenzhinweises oder eine Beispielzeile in einem Template-Literal.
Dadurch konnte die Analyse eine andere Map auswählen als diejenige,
auf die der tatsächliche Kommentar verwies.

[Der Versuchsaufbau](lab/map-links.mjs) erzeugt 3.960 JavaScript-
und 256 CSS-Texte. Je zwei synthetische Maps ordnen die erste
Codeposition verschiedenen Paketen zu. Keine Map hat den üblichen
Dateinamen der Ausgabedatei. Acorn und PostCSS bestimmen die
Kommentargrenzen. Die Referenz prüft den vollständigen Kommentar auf
eine der vorgegebenen Markierungen und berücksichtigt ausführbaren
Text zwischen Kommentaren. Die Beispiele werden nicht ausgeführt.
In 2.816 Fällen wird eine bestimmte Map erwartet, in 1.400 keine.
Geprüft wird die Auswahl über die tatsächlich bestätigte Komponente.
Die Markierungen und die Akzeptanz von JavaScript-Blockkommentaren
sind Teil der Versuchsanordnung. Der Versuch ist keine vollständige
Konformitätsprüfung zu [ECMA-426](https://tc39.es/ecma426/#sec-linking-generated-code).

| Stand | Richtige Entscheidung | Überzählige Auswahl | Fehlende Auswahl | Falsche der zwei Maps |
| --- | ---: | ---: | ---: | ---: |
| [1.1.0](qa/map-links-baseline.json) | 1.702 | 212 | 1.550 | 752 |
| [Rückwärtssuche](qa/map-links-first.json) | 2.080 | 872 | 392 | 872 |
| [Prüfung der Kommentargrenzen](qa/map-links.json) | 4.216 | 0 | 0 | 0 |

Der erste Versuch erkannte mehr gültige Verweise. Gleichzeitig stieg
die Zahl der unbegründeten und der vertauschten Zuordnungen. Deshalb
prüft die überarbeitete Variante bei konkurrierenden Markierungen die
lexikalischen Grenzen. Die drei Protokolle enthalten gleiche Prüfsummen
für Fallliste, Sollwerte, Skript und Labor-Lockfile. Die Fälle wurden
anhand bekannter Fehler entworfen. Die Wiederholung auf diesen Daten
erlaubt keine Schätzung der allgemeinen Trefferquote.

Wiederholung nach dem Build mit `node research/lab/map-links.mjs --check`.

### Externe Importe und von Plugins erzeugte Dateien

In einer synthetischen Datei mit gleichzeitig vorhandenen esbuild-
und Webpack-Daten entschied die Reihenfolge der Adapter über die
Zuordnung. Eine Null in der ersten Tabelle führte zu `EXCLUDED`, der
explizit gewählte zweite Adapter ergab `BUILD_INCLUDED`. Die Automatik
berücksichtigt jetzt beide Beobachtungen. Die widersprüchliche
Zuordnung bleibt offen. Der zugehörige
[CLI-Test](../test/cli/analyze-build.test.ts) prüft auch den gespeicherten
Bericht, die SBOM-Bindung und den Ausschluss als Freigabebedingung.

Eine zweite Fehlerursache ließ sich ohne präparierte Metadaten
reproduzieren. In einem ersten Versuch blieb die Webpack-Auswertung
bereits wegen zusammengefasster Laufzeitmodule und abhängiger Module
offen. Mit `runtimeModules` und `dependentModules` waren die
Einzelangaben sichtbar. Eine extern importierte Bibliothek wurde dann
ausgeschlossen, obwohl ein Plugin aus derselben Installation eine
Datei mitlieferte. Bei Rollup reichte dafür ein regulärer
`generateBundle`-Aufruf mit `emitFile`.

Der [Versuch](lab/emitted-assets.mjs) kreuzt Rollup 5.2.1 und Webpack
5.114.4 mit zwei Minifizierungsstufen und sechs Ausgaben. In allen
Fällen bleibt der Import extern. Zusätzlich wird entweder keine Datei,
ein Hinweis als Textdatei, JavaScript oder CSS aus dem npm-Paket oder
JavaScript oder CSS aus der Anwendung mitgeliefert. Eine eindeutige
Zeichenfolge im ausgelieferten Inhalt entscheidet unabhängig vom
Metadatenformat über die Präsenz. Keine Anwendung wird ausgeführt.
Die Prüfsummen der Artefaktlisten aller 24 Paare sowie die Prüfsummen
von Versuchsprogramm und Labor-Lockfile stimmen überein.

| Auswertung | Falsche Ausschlüsse bei 8 Auslieferungen | Richtige Ausschlüsse bei 16 fehlenden Paketen | Ungeklärt |
| --- | ---: | ---: | ---: |
| [1.1.0](qa/emitted-assets-baseline.json) | 8 | 16 | 0 |
| [Nachprüfung](qa/emitted-assets.json) | 0 | 8 | 16 |

Die neue Regel behandelt JavaScript und CSS außerhalb des Modulgraphen
als Lücke in der Abdeckung. Bei Rollup ist das ein Asset, bei Webpack
eine Datei ohne zugeordneten Chunk. Die acht Fälle mit eigenem Code
der Anwendung zeigen den Preis dieser Entscheidung. Ohne weitere
Herkunftsbelege lässt sich die Urheberschaft nicht aus dem Dateityp
bestimmen. Eigene Formate, Binärinhalte und Dateien innerhalb
regulärer Chunks werden mit diesem Versuch nicht abgedeckt.
Die Beispiele wurden nach der Fehlerbeobachtung entwickelt und gehören
nicht zur unabhängigen Validierung. Die Nachprüfung erfolgt nach dem
Build mit `node research/lab/emitted-assets.mjs --check`. Für die
Vergleichsmessung wurde dasselbe Programm in einer separaten Kopie
von 1.1.0 ohne `--check` ausgeführt.

#### Kopien mit konkreten Dateinamen

Ein [zweiter Durchlauf](qa/named-assets.json) des Versuchs verwendet
32 neu erzeugte Builds. Das Plugin gibt jetzt den Ursprung als
`originalFileName` an Rollup oder als `sourceFilename` an Webpack.
Die tatsächlich erzeugten Exporte enthalten `originalFileNames`
beziehungsweise `info.sourceFilename`. Jede Auslieferung wird einmal
ohne und einmal mit lokalem Abgleich ausgewertet. Das Skript prüft
identische Artefaktlisten pro Paar und ermittelt die Bytegleichheit
der betreffenden Datei separat mit `Buffer.equals`.

| Herkunft | Builds | Paketcode ausgeliefert | Bestätigt ohne Abgleich | Bestätigt mit Abgleich |
| --- | ---: | ---: | ---: | ---: |
| Korrekter Paketpfad | 8 | 8 | 0 | 4 |
| Paketpfad, nach dem Build geänderte Installation | 8 | 8 | 0 | 0 |
| Eigenes Anwendungsmodul | 8 | 0 | 0 | 0 |
| Anwendungsmodul mit falschem Verweis auf das Paket | 8 | 0 | 0 | 0 |

Nur die vier unveränderten Paketdateien mit zutreffender Angabe und
passender Installation wurden bestätigt. Der lokale Abgleich ließ
28 Fälle offen. Dazu zählen vier weitere tatsächliche Auslieferungen
mit veränderten Bytes durch Minifizierung und acht mit nachträglich
geänderter Installation. Die übrigen 16 Fälle enthalten keinen
Paketmarker. Es gab in dieser Reihe keine falsche Bestätigung.
Alle 20 Unterschiede zwischen einer benannten Paketquelle und den
ausgelieferten Bytes führten zu `asset-source-mismatch`. Ein
unveränderter Anwendungsinhalt mit einer zutreffenden Pfadangabe zum
Anwendungsmodul wurde keinem Paket zugerechnet. Ein falsch deklarierter
Herkunftspfad zu einer bytegleichen Datei in einem anderen Paket bleibt
mit diesem Verfahren prinzipiell schwer unterscheidbar.

Reproduktion mit `node research/lab/emitted-assets.mjs --named --check`
nach dem Build. Diese gezielt konstruierten Kontrollfälle sind ein
Entwicklungstest. Die Zahl der bestätigten Kopien liefert keine
Schätzung der Trefferquote bei realen Projekten.

### Ausgabepfade mit Sonderzeichen

Die Analyse behandelte Dateinamen wie Modulbezeichner. Sie entfernte
Loader-Präfixe und URL-Zusätze und dekodierte Prozentfolgen auch in
wörtlichen Dateinamen. In einem weiteren Fehlerfall brachte ein
absoluter Pfad zu einem fremden Projekt dieselbe Zuordnung zustande,
wenn er zufällig unterhalb des Arbeitsverzeichnisses des aufrufenden
Prozesses lag. [Regressionsfälle](../test/build/output-paths.test.ts)
zeigen, wie die fälschliche Zuordnung einer Null einen Ausschluss
begründen konnte.

Der erste Korrekturversuch behandelte sämtliche Ausgabepfade
wörtlich. Ein echter Webpack-Build widerlegte diese Annahme. Der
Statistikeintrag `app.js?tag.js` beschrieb die Datei `app.js`.
Beim Namen `a#b.js` entstand die Datei `a`. Der erste Suchlauf erfasste
nur Dateien mit der Endung `.js` und übersah diese beiden Ausgaben
mit und ohne Maps. Der [überarbeitete Versuch](lab/output-paths.mjs)
sucht den Nutzlastmarker in den erzeugten Dateien unabhängig von der
Endung. Dabei werden nur Maps und JSON-Dokumente übersprungen.
Die Webpack-Korrektur entfernt den Query- und Fragmentanteil bereits
bei der Zuordnung von Assets und Chunk-Dateien.

Pro Bundler wurden neun Namen mit und ohne Maps angefordert. Webpack
lehnte `a!b.js` in beiden Konfigurationen ab. Die beiden abgelehnten
Versuche gehen nicht in die Auswertung der Ausgaben ein. Für alle
70 erzeugten Auslieferungen stimmen die Prüfsummen der Artefaktlisten
im [Ausgangslauf](qa/output-paths-baseline.json) und in der
[Wiederholung](qa/output-paths.json) überein.

| Bundler | Erzeugte Builds | `missing-output` in 1.1.0 | `missing-output` nach Korrektur |
| --- | ---: | ---: | ---: |
| esbuild | 18 | 10 | 0 |
| Rollup | 18 | 10 | 0 |
| Webpack | 16 | 4 | 0 |
| Vite | 18 | 10 | 0 |

Die Zahl der Fälle mit `BUILD_INCLUDED` stieg von 15 auf 31.
Die Zahl der mit `ARTIFACT_CONFIRMED` bewerteten Fälle blieb bei 21.
Ein passender Dateiname beweist noch keine Auslieferung des Pakets.
Bei Vite wurde der Marker in dieser Anwendung als Konstante eingefügt.
Die Map lieferte dafür keine dem Bibliotheksmodul zugeordnete
Codeposition. In vier Rollup-Builds führte die als URL ausgewertete
Map-Verknüpfung zu keiner vorhandenen Datei. Die Analyse bestätigte
die Auslieferung dann nicht anhand einer ähnlich benannten Map.

Reproduktion mit `node research/lab/output-paths.mjs --check` nach
dem Build auf einem Dateisystem, das diese Namen erlaubt. Für den
Ausgangslauf wurde das gleiche Programm im Stand 1.1.0 ohne `--check`
verwendet. Der Versuch auf macOS erlaubt keine Aussage über native
Windows-Dateisysteme. Die Pfadtests mit Windows-Trennzeichen prüfen
lediglich die Interpretation vorhandener Zeichenfolgen.

Die [Fortsetzung](QA_KONTROLLEN.md) behandelt die Rollen von
Workspace-Abhängigkeiten, große Versionsmengen und die Kontrollreihen
zu umbenannten Dateien sowie separaten Wasm-Modulen. Dort ist auch
der gemeinsame Wiederholungslauf der zwölf Kontrollreihen beschrieben.
