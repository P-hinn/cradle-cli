# Gegenproben zu Installationen und Binärmodulen

## Einordnung am 28.12.2026 (UTC)

Dieser Nachtrag setzt die [Prüfung des veröffentlichten Stands 1.1.0](QA_PRUEFUNG.md)
fort. Die hier verglichenen Zwischenstände enthalten bereits Teile der dort
beschriebenen Korrekturen. Die Fälle wurden gezielt für vermutete
Fehler ausgewählt und waren bei der Entwicklung bekannt. Sie verändern
die unabhängigen Validierungswerte in [RESULTS.md](RESULTS.md) nicht.
Alle Binärmodule und die zugehörigen Eingaben sind kontrollierte
Beispiele. Es wurde kein Modul aus einer untersuchten Anwendung ausgeführt.

## Wann ist eine Installation optional?

Zwei Mitglieder eines Monorepos können dieselbe Paketversion in
unterschiedlichen Rollen verwenden. Bei einer Projektion auf ein Mitglied
behielt die Analyse zunächst die vereinigten Rollen aller Mitglieder.
Dadurch erschien ein ausschließlich optionales Paket im betrachteten
Teilprojekt als erforderlich. Das ließ sich auch bei npm, Yarn Classic
und Yarn Berry mit den [kleinen Gegenbeispielen](../test/resolve/workspace-kinds.test.ts)
nachstellen.

Der [Generator für pnpm](../scripts/check-pnpm-contexts.mjs) behält die
ursprüngliche Zufallsfolge für Knoten und Kanten bei. Eine zweite Folge
mit Startwert `928205593` wählt optionale Beziehungen. Der Kontrollweg
beginnt bei den einzelnen Deklarationen und verfolgt die tatsächlich
erreichbaren Peer-Kontexte vor der Zusammenfassung auf Installationen.
Das Skript prüft außerdem nach dem Schreiben und Wiedereinlesen von
CycloneDX und SPDX, ob ein Paket **ausschließlich** optional ist.

`node scripts/check-pnpm-contexts.mjs --roles` prüfte jeweils 240 Graphen,
1.640 Ansichten, 11.755 Zuordnungen und 33.044 Kanten. 711 Zuordnungen
waren ausschließlich optional, 4.751 kombinierten eine optionale mit
mindestens einer weiteren Rolle. Es wurden pro Durchlauf 3.280 Dokumente
eingelesen. Im [Vergleich](qa/roles.json) sind die Prüfsummen des
gemeinsamen Skripts, beider gebauten Bibliotheken und der zugehörigen
Quellstände festgehalten. Der erste Aufruf endete erwartungsgemäß an
der Abweichungsprüfung mit Status 1.

| Fehler je Zuordnung | Vor der Korrektur | Nach der Korrektur |
| --- | ---: | ---: |
| Menge der Rollen weicht ab | 5.042 | 0 |
| Ausschließlich optional falsch bewertet | 566 | 0 |
| Letzteres nach CycloneDX-Rücklesen | 711 | 0 |
| Letzteres nach SPDX-Rücklesen | 711 | 0 |

Die Zeilen überschneiden sich. Die Projektion betrachtet jetzt nur
eingehende Rollen der berücksichtigten Eigentümer. Bei mehreren Rollen
desselben Eigentümers hat eine erforderliche Kante Vorrang. Beim Austausch
der Dokumente sind teils Cradle-spezifische Eigenschaften und Kommentare
nötig. Die Übereinstimmung mit dem eigenen Leser belegt keine allgemeine
Interoperabilität mit fremden Werkzeugen.

Das erste Verfahren filterte bei jeder Projektion die gesamte Liste
eingehender Rollen. In einem lokalen Lauf mit Node 26.15.1 auf macOS
arm64 und 4.000 Mitgliedern, die eine Bibliothek verwenden, dauerte die
Auswertung aller Ansichten damit im Median 170,206 ms. Ein nach Bedarf
erstellter Index pro Auswertungsserie reduzierte diesen Wert auf 6,591 ms.
Für zehn Mitglieder stieg der Wert von 0,043 auf 0,051 ms. Beide Stände
enthielten bereits die fachliche Korrektur. Die Reihenfolge wechselte
nach jedem Paar, zwei Paare dienten dem Aufwärmen, sieben der Messung.
Gemessen wurde die Auswahl auf einem bereits aufgelösten Graphen ohne
Dateizugriffe. Der Versuch enthält je ein Drittel normale, optionale und
Entwicklungsbeziehungen, bis auf Rundung beim letzten Mitglied. Er erlaubt
keine Hochrechnung auf eine vollständige Analyse.

### Einlesen der Workspace-Manifeste

Bei einer pnpm-Kopie konnte der Versionsabgleich das Manifest aus
`local` lesen und der Lizenzabgleich dasselbe Verzeichnis später über
`./local` erneut öffnen. Die [Wechselprobe](../test/cli/build-snapshot.test.ts)
ersetzt die Datei unmittelbar nach dem ersten Lesen. Die ersten
Versuche mit der Bibliothek zählten auch nach der Beschleunigung der
CLI zwei Lesevorgänge. Der Abgleich verwendet jetzt bei beiden Pfaden
denselben Stand. Eine getrennte Installation im virtuellen Speicher
von pnpm kann weiterhin eine eigene Lizenz liefern.

Der Vergleich vom 28.12.2026 auf einem Apple M4 Pro mit Node.js 26.15.1
verwendet 512 Mitglieder mit wechselnden Rollen und einer gemeinsamen
Bibliothek. Der [Ausgangsstand](qa/benchmark-workspaces-before.json)
enthielt bereits die Änderungen des Lizenzexports. Der
[Folgestand](qa/benchmark-workspaces-after.json) begrenzt das parallele
Einlesen auf 16 Mitglieder und ordnet die Ergebnisse in der ursprünglichen
Reihenfolge ein. Beide Läufe nutzen denselben
[Messcode](../scripts/benchmark.mjs) mit `--workspaces`. Der Vergleich
per `--compare` prüft die Mediane und die Gleichheit der Ergebnisse.

| Paketmanager | Auflösung vorher in ms | Auflösung danach in ms | CLI vorher in ms | CLI danach in ms |
|---|---:|---:|---:|---:|
| npm | 9,27 | 9,98 | 155,44 | 90,80 |
| pnpm | 68,69 | 34,37 | 175,59 | 105,88 |
| Yarn Classic | 60,68 | 28,59 | 162,07 | 107,29 |
| Yarn Berry | 67,67 | 33,18 | 160,86 | 104,76 |

Je Zelle ist der Median aus fünf neuen Prozessen angegeben. Die
CLI-Messung umfasst das Laden des Befehls, Einlesen, Analysieren und
Schreiben der Ergebnisse. Für jede der acht Aufgaben waren die
Ergebnisprüfsummen in allen zehn Prozessen gleich. Der Median des
maximalen RSS änderte sich je Aufgabe um weniger als zwei MiB.
Die npm-Auflösung liest die Mitglieder aus der Lockdatei und zeigt
keinen Zeitgewinn. Bei der Build-Analyse werden auch für npm die
Manifeste als Eingaben erfasst. Der Versuch misst einen lokalen
Dateibaum und die hier gewählte Größe. Die Reihenfolge der beiden
Stände war fest. Ein unabhängiger Nachweis für andere Systeme oder
Transporte ist damit nicht erbracht.

### Geänderter Status bei unverändertem Abhängigkeitsgraphen

Bei der Nachkontrolle meldete `diff --fail-on relationship` den
Wechsel einer optionalen zu einer erforderlichen Abhängigkeit nicht.
Eine flache, als optional markierte Komponente verlor beim Übergang
zu SPDX ihre Kennzeichnung, wenn keine Beziehung vorhanden war.
Sechs der ersten sieben [Regressionstests](../test/sbom/optional-diff.test.ts)
schlugen fehl. Nach der Korrektur scheiterte zunächst der bestehende
Kopientest, weil seine reduzierten JavaScript-Objekte keine Rollen
enthielten. Fehlende Angaben werden jetzt ohne Zusatzkennzeichnung
verarbeitet.

Für den [Paarvergleich](qa/optional-comparison.json) vom 28.12.2026
wurden sechs Beziehungen zwischen drei Deklarierenden, darunter das
Produkt, und zwei Zielpaketen festgelegt. Die sechs Kennzeichen liefern
64 Kombinationen. Alle 4.096 geordneten Paare wurden je einmal mit zwei
verschiedenen Elternpaketen und mit zwei Kopien derselben Version
geprüft. Bei Kopien zählt die Verteilung der markierten Kanten.
Eine Vertauschung der Kopien allein ändert den Sollwert nicht.
Die Solländerungen stammen direkt aus den Kennzeichen. Der Messweg
schreibt 128 CycloneDX- und 128 SPDX-Dokumente, liest sie wieder ein
und vergleicht jeweils die erste Ansicht mit der zweiten.

Von 8.192 Paaren hatten 8.016 mindestens eine erwartete Änderung.
Der hier geprüfte Zwischenstand vor der Korrektur verfehlte diese
8.016 Paare, der angepasste Stand erfüllte alle 8.192 Erwartungen.
Die Prüfsummen der beiden gebauten Bibliotheken und des gleichen
Generators sind archiviert. Diese künstlichen Paarungen sind stark
voneinander abhängig und messen die Abdeckung einer festen Fallmenge.
Sie treffen keine Aussage über Fehlerquoten bei fremden SBOMs.

### Lizenzlisten beim Wechsel des Formats

Die [Kontrolle der Lizenzlisten](../test/sbom/mixed-licenses.test.ts)
wurde am 28.12.2026 nach einem Fehler beim Schemaabgleich ergänzt.
Die ersten elf Beispiele lieferten sieben Fehler. Darunter waren
gemischte Listen in CycloneDX 1.6, fehlende freie Lizenznamen am
SPDX-Produkt und wachsende Klammerpaare nach mehreren Konvertierungen.
Bei drei weiteren Eingaben mit widersprüchlichen Lizenzfeldern
akzeptierte die Prüfung mit alleiniger Freigabe von `MIT` das erste
Feld. Die widersprüchlichen Einträge führen nun zum Eingabefehler.

Zwölf Texte bildeten alle geordneten Listen mit einem bis drei Elementen
einschließlich Wiederholungen. Jede der 1.884 Listen wurde dem Produkt
und einer Abhängigkeit zugewiesen. Die Kontrolle nutzte die mitgelieferten
Schemata und vier Regelsätze. Die lokal gebaute Fassung von 1.1.0
lieferte 1.620 Schemafehler auf Dokumentebene bei CycloneDX 1.6 und
1.300 abweichende Listen freier Namen beim SPDX-Produkt. Bei CycloneDX
1.7 traten beide Abweichungen nicht auf. Nach der Korrektur erfüllten
alle 5.652 Dokumente die jeweilige Schemaprüfung. Die freien Namen am
Produkt blieben erhalten. Der Vergleich der Paketangaben und die
Entscheidungen der vier Regelsätze stimmten in beiden Ständen jeweils
mit der Eingabe überein. Cradle konnte also auch die eigenen formal
ungültigen Dokumente einlesen. Daher ist die separate Schemaprüfung
wesentlich. Dieser Versuch bewertet weder die Rechtslage noch die
Lizenzverträglichkeit der Pakete.

Die neuen Kontrollen sind in `npm test` enthalten. Die
[Spezifikation für 1.6](https://cyclonedx.org/docs/1.6/json/) und
[diejenige für 1.7](https://cyclonedx.org/docs/1.7/json/) erlauben
unterschiedliche Formen der Liste.

### Lizenzangaben je pnpm-Peer-Installation

Am 28.12.2026 (UTC) zeigte die Nachprüfung, dass der
[Stand aus E18](qa/final-comparison.json) die Peer-Kanten beim Auswählen
eines Workspace getrennt hielt, seine Lizenzen aber bereits je
Veröffentlichung zusammengefasst hatte. Eine vorhandene Angabe konnte so
eine fehlende bei einer anderen Installation ersetzen. Wichen die Angaben
voneinander ab, verlor der Bericht beide Begriffe. Der erste
Korrekturversuch trennte die einzelnen Workspaces. Sobald ein Workspace
mehrere Kopien erreichte, konnte eine explizite Sperre weiterhin
verschwinden. Daraufhin wurde der Sollwert für die gemeinsame Auswertung
präzisiert und der Vergleich für beide Stände wiederholt.

Die hier verwendete Testrichtlinie sperrt `Apache-2.0` und verlangt bei
unbekannten Angaben eine Prüfung. Sie dient ausschließlich dazu, die
Entscheidungen unterscheidbar zu machen. Eine gemeinsame Deklaration
setzt übereinstimmende Angaben aller erreichten Installationen voraus.
Ein beobachteter gesperrter Begriff bleibt auch bei fehlender gemeinsamer
Deklaration gesperrt. Kein vorgegebener Paketname löst eine Lizenzregel aus.

**Kontrolle an einem installierten Verzeichnisbaum.** pnpm 10.18.0
installierte offline mit `--ignore-scripts --ignore-pnpmfile
--frozen-lockfile --package-import-method=copy` in einem neuen temporären
Verzeichnis zwei Workspaces. Beide deklarierten `react-dom@18.2.0`, einer
mit `react@18.2.0`, einer mit `react@18.3.1`. Die beiden ursprünglichen
Manifeste für `react-dom` waren bytegleich. Die Prüfung ersetzte deren
Lizenzfelder gezielt durch `MIT`, `Apache-2.0` oder ein fehlendes Feld,
jeweils unabhängig voneinander. Die Änderungen betreffen nur lokale
Versuchskopien und sagen nichts über die realen Lizenzen der Pakete aus.

Bei 9 Belegungen und 2 Workspaces waren vorher 8 von 18 Entscheidungen
falsch. Davon ergaben 4 einen falschen CLI-Exitcode, je zwei verfehlte
und zwei unberechtigte Sperren. Nach der Korrektur gab es in diesen
18 Auswertungen keine Abweichungen. Bei 54 Dokumenten sank die Zahl
falscher gemeinsamer Deklarationen nach Rückimport von 24 auf 0.
Dieser Versuch verwendete eine einmalige lokale Prüfhilfe. Die
[Regressionstests](../test/resolve/pnpm-contexts.test.ts) erzeugen die
relevanten Ordner und Manifeste selbst, auch für einen umgeleiteten
Speicherpfad und einen gemeinsamen Installationspfad.

**Kontrolle aller Teilmengen.** Der [Generator](../scripts/check-pnpm-licenses.mjs)
erzeugt drei mögliche Angaben auf drei Kopien, die über unterschiedliche
Zwischenpakete erreichbar sind. Alle 27 Belegungen werden mit zwei
Reihenfolgen der Snapshots geprüft. Pro Graph gibt es sieben nichtleere
Teilmengen und damit insgesamt 378 Workspace-Ansichten. Diese gezielt
gewählte Verteilung lässt keinen Schluss auf die Fehlerhäufigkeit in
beliebigen Projekten zu.

| Abweichung | Stand E18 | Nach Korrektur |
| --- | ---: | ---: |
| Gemeinsame Deklaration | 192 | 0 |
| Beobachtete Begriffe oder Kennzeichnung als unvollständig | 276 | 0 |
| Entscheidung der Richtlinie | 228 | 0 |
| Darunter verfehlte Sperren | 108 | 0 |
| Darunter unberechtigte Sperren | 24 | 0 |
| Entscheidungen nach Rückimport aus 1.134 Dokumenten | 684 | 0 |

Die Grenzen der Tests, die SHA-256-Werte beider lokalen Stände und
die [Zählungen](qa/peer-licenses.json) sind hier getrennt vom
Versionsvergleich mit 1.1.0 erfasst. Eine Wiederholung ist nach dem
Build mit `node scripts/check-pnpm-licenses.mjs` möglich. Das Programm
vergleicht die Entscheidung und die Einzelangaben vor und nach dem
Rückimport aus CycloneDX 1.6, CycloneDX 1.7 und SPDX 2.3. Es bricht
bei einer Abweichung nach Ausgabe der Zählungen ab. Die Prüfung der
Gesamtmenge ersetzt keine Zuordnung in einer fremden, bereits
zusammengefassten SBOM. Bei abweichenden oder gekürzten Namen im
virtuellen Speicher kann der Lizenznachweis offenbleiben.

**Wiederholung nach der Korrektur.** Der [erneute Abgleich](qa/peer-repeat.json)
verwendete dieselbe Version des Prüfprogramms wie E18. Auf jedem der
drei Systeme blieben die bewerteten Entscheidungen der 752
Fall-Methoden-Paare erhalten. 550 Analysepaare waren jeweils bytegleich.
Die Feldabweichungen hatten dieselbe Verteilung wie in E18. Gegenüber
dem Archiv unterschieden sich im Paarversuch 5 der 100 Validierungseingaben
unter macOS, 8 unter Debian und 6 unter Alpine. Die 44 Entwicklungseingaben
blieben unverändert. Die erneute Regression auf macOS ergab 752 stabile
Gruppen und 550 unveränderte Analysehashes gegenüber dem Archiv.
Die zwölf Zusatzreihen bestanden die Kontrollen. Alle 21 Aufgaben aus
den drei Laufzeitversuchen lieferten dieselben Ergebnisprüfsummen wie der
jeweilige Entwicklungsstand in E18. Der Bericht hält für diese Wiederholung
nur die Übereinstimmung der Ergebnisse fest. Die Zeitwerte in
[E18](QA_ABGLEICH.md) beziehen sich weiter auf den dort angegebenen Stand.

## Produktidentität, SBOM-Import und große Versionsmengen

- Ein Produkttitel mit Leerzeichen konnte in beiden Formaten einen
  unzulässigen npm-Bezeichner erzeugen. Das Schreiben gelang, die eigene
  Qualitätsprüfung brach beim Einlesen mit Status 2 ab. Die
  [Regressionstests](../test/resolve/product-identity.test.ts) trennen
  Produktnamen als Freitext von tatsächlichen npm-Koordinaten. Ein
  lokaler Rundlauf mit 32.246 akzeptierten Paaren aus Name und Version
  ergab nach der Änderung keine Abweichung im dekodierten Paar.
- Widersprüchliche skalare Angaben etwa zu Geltungsbereich, direkter
  Abhängigkeit oder Entwicklungsrolle wurden abhängig von der Reihenfolge
  übernommen. Der Import weist solche Widersprüche zurück. Mehrfachwerte
  mit gleicher Bedeutung bleiben zulässig. Die Prüfung umfasst auch
  Zeilenenden mit Wagenrücklauf in SPDX-Kommentaren.
- Eine große Versionsmenge für denselben Paketnamen ließ den Vergleich
  beim Entpacken als Funktionsargumente abbrechen. Die Iteration über
  die Elemente wurde mit `node scripts/check-sbom-copies.mjs --large`
  in beiden Richtungen bei 131.072 Versionen geprüft.
- Für die Auflösung von pnpm-Pfaden wurde zunächst nur die Suche nach
  der passenden Version indiziert. Bei 24.576 Pfaden und vier Versionen
  stieg die Zeit im Median von 16,43 auf 17,92 ms. Nach Entfernung
  wiederholter Zerlegung und Verkettung des Pfades ergaben sich 13,60 ms.
  Bei 2.048 Versionen waren es 134,39, 17,93 und 15,71 ms. Ein lokaler
  Abgleich von 400.000 Zuordnungen kam in beiden Endständen zum gleichen
  Ergebnis. Das sind isolierte Entwicklungsmessungen mit zwei Aufwärm-
  und sieben Messrunden. Die vorliegende Verteilung ist konstruiert.
  Für die wiederholbaren Lastvergleiche des Gesamtprojekts gilt das
  [gesonderte Messprotokoll](QA_PRUEFUNG.md#laufzeit-und-speicher).

## Kann ein externer Import zugleich eine ausgelieferte Datei sein?

### Rollup und Webpack

Die [Versuchsreihe](lab/resource-assets.mjs) lässt einen Import extern
und erzeugt mit einem eigenen Plugin eine zweite Datei. Sechs Paare aus
Nutzlast und Ausgabename decken Skripte, eine CSS-Datei und Wasm mit
regulärer Endung, `.bin` oder ohne Endung ab. Pro Paar werden die
unveränderte Paketdatei mit und ohne Quellenangabe, eine eigene Datei
der Anwendung, eine falsche Quellenangabe, eine nach dem Build geänderte
Installation und ein Platzhalter geprüft. Der Sollwert entsteht durch
direkten Bytevergleich der Ausgabe mit der vorher festgelegten Nutzlast.

Von 72 realen Builds enthielten 36 die Nutzlast. Der
[erste Stand](qa/resource-assets-before.json) schloss die Komponente
in allen 72 Fällen aus. Die positive Angabe zur externen Kante reichte
aus, obwohl die getrennt ausgelieferte Datei keiner Modulaufstellung
unterlag. Das erste Gegenmittel ließ das Inventar offen. Damit entfielen
alle falschen und auch alle richtigen Ausschlüsse. Ein Dateiname reicht
umgekehrt nicht aus, um die Herkunft zu belegen.

Im [Nachtest](qa/resource-assets.json) prüft `--match-sources` die
wörtliche, im Export genannte Quelle an einer bekannten Installation,
deren Manifest und die SHA-256-Werte von Quelle und Ausgabe. Auch eine
Datei ohne Endung kann so einer Quelle zugeordnet werden. Eine frühe
Fassung lieferte eine Bestätigung, die der Leser für gespeicherte
Analysen wegen der Einordnung als `asset` ablehnte. Die Versuchsreihe
liest jetzt jede erzeugte Analyse sofort wieder ein.

| Auswertung | Richtig bestätigt | Falsch bestätigt | Falsch ausgeschlossen | Richtig ausgeschlossen | Offen |
| --- | ---: | ---: | ---: | ---: | ---: |
| Erster Stand mit lokaler Prüfung | 0 | 0 | 36 | 36 | 0 |
| Nachtest ohne lokale Prüfung | 0 | 0 | 0 | 0 | 72 |
| Nachtest mit lokaler Prüfung | 12 | 0 | 0 | 0 | 60 |

24 vorhandene Paketdateien blieben ohne Bestätigung, weil der Hinweis
fehlte oder die installierte Datei nachträglich geändert wurde. Der
Trefferanteil unter den tatsächlich vorhandenen Dateien beträgt 12/36.
Die übrigen 36 offenen Fälle sind Negativkontrollen. Ohne positive
Entscheidungen ist eine Precision nicht definiert.

### Vite und esbuild

Die [zweite Versuchsreihe](lab/resource-loaders.mjs) verwendet
Vite-URL-Importe und den esbuild-Dateilader. In einem Vorversuch
berichtete esbuild für das 27 Byte große Modul 27 Byte in der
Binärdatei und weitere 45 Byte im referenzierenden JavaScript. Der
JavaScript-Beleg allein kann deshalb keine Kopie des Moduls bestätigen.

Für beide Bundler wurden zwei Namensregeln mit und ohne Maps und je
sechs Varianten gebaut. Diese umfassen eine unveränderte Paketdatei,
eine eigene Datei der Anwendung, eine ausgetauschte Quelle, ein
ausgetauschtes Ergebnis, ein leeres Modul und eine unvollständige
Herkunftsangabe. Für Vite wurde im letzten Fall `src` entfernt, bei
esbuild der Beitrag um ein Byte vermindert.

| Auswertung | Builds | Paketbytes vorhanden | Bestätigt | Falsch bestätigt | Falsch ausgeschlossen |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Vor Erweiterung](qa/resource-loaders-before.json) | 48 | 24 | 0 | 0 | 0 |
| [Nach Erweiterung](qa/resource-loaders.json) ohne lokale Prüfung | 48 | 24 | 0 | 0 | 0 |
| Nach Erweiterung mit lokaler Prüfung | 48 | 24 | 8 | 0 | 0 |

Die acht Treffer verteilen sich gleichmäßig auf beide Bundler.
16 vorhandene Nutzlasten blieben wegen geänderter Quellen oder
unvollständiger Metadaten unbestätigt. `BUILD_INCLUDED` ist in dieser
Tabelle keine Bestätigung. Sie erfasst nur den expliziten Nachweis der
Binärdatei. Vorher und nachher stimmten Fallkennzeichen und SHA-256 der
verglichenen Ressource in beiden Versuchsreihen überein.

Zusätzliche [Einzeltests](../test/build/resource-copies.test.ts)
lieferten in einem Zwischenstand sechs Bestätigungen trotz
widersprüchlicher Laderangaben und einen falschen Ausschluss bei
einer umbenannten Ressource mit Nullbeitrag. Das Verfahren prüft nun
auch die Art des Eintrags und unvollständige Beiträge zu potenziellen
Codeausgaben. Bei zwei nachträglich geänderten Modulpfaden erkannte
der Leser den Widerspruch zunächst nicht. Er fordert jetzt bei diesen
beiden Bundlern einen passenden Ausgabeeintrag für den Kopienbeleg.

### Grenzen und direkte Verzeichniskopien

Ein syntaktisch gültiges Wasm-Modul kann nur eine Kopfzeile enthalten.
Daher verlangt die Analyse nach der Validierung einen Codeabschnitt
mit mindestens einem Funktionseintrag. Eine reine Importtabelle oder
ein benutzerdefinierter Abschnitt mit scheinbar passenden Bytes reicht
nicht. Die Analyse ermittelt weder aufgerufene Funktionen noch die
Erreichbarkeit des Codes. Auch bytegleiche Dateien verschiedener
Herkunft lassen sich allein über den Inhalt nicht unterscheiden.

Bei einem ausgelieferten `node_modules`-Baum kann das nächste
Paketmanifest zusammen mit einer `.wasm`-Datei den Nachweis ohne
Vergleich mit der Installation liefern. Ein Manifest des Elternpakets
darf keinen fehlenden Nachweis für eine verschachtelte Installation
ersetzen. Der Prüfpfad begrenzt die betrachteten Module auf 4 MiB.
Deaktivierte Laufzeitunterstützung oder unbekannte Binärmerkmale
können zu fehlenden Bestätigungen führen.

Auf macOS arm64 wurden mit Node 22.9.0, 22.20.0, 24.14.0 und 26.15.1
je fünf kleine künstliche Export- oder Verzeichnisfälle mit und ohne
`--jitless` betrachtet. Jeder Fall umfasste einen Aufruf der gebauten
Analyse und die erneute Prüfung beider SBOM-Formate jeweils mit und
ohne geforderte Bestätigung. Alle 200 CLI-Aufrufe lieferten den
erwarteten Status. In den Läufen ohne Wasm-Validator blieb die
Bestätigung aus. Die 200 Aufrufe sind keine zusätzlichen Bundler-Builds.

## Tatsächlich installierte npm-Pakete

Die Kontrolle verwendete ein lokal gepacktes Archiv des in Entwicklung
befindlichen Quellstands. Die Versionsangabe darin war weiterhin 1.1.0.
Das Archiv ist über seine eigene Prüfsumme im
[Vergleichsprotokoll](qa/deployment.json) identifiziert. Es entspricht
keiner neuen Veröffentlichung. Die Installation in einem leeren
Testprojekt erfolgte mit npm 11.21.3 und deaktivierten Installationsskripten
und Binärverknüpfungen. Der resultierende `node_modules`-Baum wurde
unter `stage` übernommen. Der Sollwert der Installationen ergibt sich
aus der Lockdatei des Konsumenten und den tatsächlich vorhandenen
Paketen. In beiden großen Ansichten stimmten die 334 Dateipfade nach
Ergänzung des gewählten Wurzelpfades sowie Längen und SHA-256-Werte
überein. Das Feld `compared` nennt den Zeitpunkt des abschließenden
Vergleichs der abgelegten und neu gemessenen Beobachtungen.

| Auswahl | Ausgangsstand | Mit erhaltener Installationskette | Zusätzlich mit Datenprüfung |
| --- | ---: | ---: | ---: |
| `stage` | 5 | 5 | 7 |
| `stage/node_modules` | 0 | 5 | 7 |
| `stage/node_modules/semver` | 0 | 1 | 1 |

Der Fehler im ersten Stand entstand durch die Entfernung des gesamten
Auswahlpfades vor der Suche nach der Paketgrenze. Die Korrektur erhält
die Installationskette, begrenzt die Suche nach Manifesten jedoch auf
die gemessenen Dateien. Eine weitere Lücke betraf `spdx-exceptions`
2.5.0 und `spdx-license-ids` 3.0.24. Beide lieferten Listen als
`index.json` aus. Die Standardprüfung auf Skript-, CSS- oder
Wasm-Inhalte erfasste diese Daten nicht.

Bei beiden Paketen entsprach `index.json` dem Einstieg nach der
[Verzeichnisregel von Node](https://nodejs.org/api/modules.html#all-together).
Die ebenfalls enthaltene `deprecated.json` begründete keine eigene
Zuordnung. Beide Einzelpakete wurden auch bei separater Auswahl
bestätigt. Für alle fünf Verzeichnisansichten wurden beide SBOM-Formate
einschließlich der Bindung an die Analyse verifiziert. Die
[Einzeltests](../test/build/data-entry.test.ts) enthalten außerdem
widersprüchliche, leere und beschädigte Daten sowie feste
`main`- und `exports`-Angaben. Die Datenprüfung belegt die Auslieferung
einer Paketressource. Sie liefert keine Aussage über ausführbaren
Code in dieser Ressource.

Das [Paketprüfprogramm](../scripts/smoke-package.mjs) wiederholt die
beiden größeren Ansichten bei `npm run test:package`. Es kopiert die
installierten Dateien ohne die Befehlsverknüpfungen in `.bin`. Die
Abhängigkeiten des Konsumenten können sich innerhalb zulässiger
Versionsbereiche ändern. Die gemeinsame Dateiprüfsumme wird daher pro
Durchlauf verglichen. Sie gilt nur für die dort untersuchte Auslieferung.

### Abweichende npm-Pfade durch Verzeichnisverknüpfungen

Der erste Versuch zur Übernahme der Paketprüfung scheiterte bereits
beim Ermitteln des Sollwerts. Auf macOS bezeichnete der an npm
übergebene Pfad unter `/var` denselben Projektordner wie der vom
Prozess verwendete Pfad unter `/private/var`. In der Lockdatei enthielt
`version` einen `file:`-Verweis vom Aufrufpfad zum physischen Ordner.
Die sieben Installationspfade begannen ebenfalls mit dieser relativen
Strecke. Die Prüfung erwartet nun einheitliche Pfade und verwendet beim
Packen und Installieren den physischen Projektordner.

Eine getrennte Probe mit `npm install --prefix` reproduzierte den
Effekt mit einem benachbarten und einem tiefer verschachtelten
Linkziel. Über vier Node-Versionen wurden dieselben drei abgelegten
Installationen über jeweils drei Pfadschreibweisen geprüft. Vor der
Korrektur ergaben alle neun Varianten je Node-Version null Komponenten.
Danach ergaben acht Varianten jeweils sieben Komponenten. Beim direkten
Aufruf über den tieferen Zielpfad ließ sich der ursprüngliche
Linkpfad allein aus dem Pfadende nicht sicher rekonstruieren.
Die fehlende Wurzelbeziehung blieb als Hinweis sichtbar. Die
verschiedenen Schreibweisen sind keine unabhängigen Installationen.

Ein vierter Versuch mit einem Workspace schrieb nur den Link und
keinen Paketeintrag für das Mitglied. Hier fehlte die Versionsgrundlage
tatsächlich. Alle drei Schreibweisen führten nach der Korrektur zu
einem Auflösungshinweis. Der CLI-Abgleich mit beiden Dokumentformaten
lief auf Node 22.9.0, 22.20.0, 24.14.0 und 26.15.1. Kontrollierte
[Lockdateien](../test/resolve/npm-project-links.test.ts) prüfen
zusätzlich Konflikte und die Abgrenzung zu fremden Ordnern. Keiner
dieser Fälle erfordert das Öffnen eines Pfades aus der Lockdatei.

## Wiederholung der Kontrollen

Aus dem Projektstamm nach Installation der beiden festgelegten
Abhängigkeitsstände mit deaktivierten Installationsskripten ausführbar.

```sh
npm run build
node scripts/check-pnpm-contexts.mjs --roles
node scripts/check-pnpm-licenses.mjs
node scripts/check-sbom-copies.mjs --large --optional
node research/lab/resource-assets.mjs --check
node research/lab/resource-loaders.mjs --check
npm --prefix research/lab run recheck
npm --prefix research/lab test
```

Der [erste Gesamtabgleich](qa/recheck-10.json) bezog zehn Kontrollreihen
mit 6.947 Fällen ein. Der [erweiterte Abgleich](qa/recheck.json) enthält
zusätzlich die 72 und 48 Ressourcenfälle, insgesamt 7.067 Fälle. Diese
Summe vermischt unter anderem einzelne Kommentarpositionen mit ganzen
Builds und ist keine gemeinsame Stichprobe zur Berechnung eines F1-Werts.

Das [Vergleichsprogramm](lab/qa.mjs) fand im erweiterten Lauf dieselben
fachlichen Zuordnungen. Zwölf Vite-Zeilen wichen bei den Rohdaten ab.
Vier entfielen auf wechselnde Dateinamen und Hashes im Versuch zum
Verlust eines Dateinachweises, acht auf JavaScript-Hashes im Versuch zu
Lizenzhinweisen. Das Programm vergleicht in diesen Zeilen weiterhin die
Dateirollen und deren Zuordnung. Es dokumentiert die betroffenen
Zeilenindizes und beide Prüfsummen. Eine abweichende Binärressource
würde den Abgleich fehlschlagen lassen.

Die Prüfsumme `engine` stammt aus dem ursprünglichen Versuchsprotokoll
und deckt nur dessen Quellauswahl ab. `implementation` berücksichtigt
alle TypeScript-Quellen unter `src` und die Lockdatei des Hauptprojekts.
Beide Werte dienen hier der lokalen Identifikation eines Zwischenstands.
Sie ersetzen weder ein Versionsarchiv noch einen externen Zeitnachweis.

Die anschließenden [Versuche mit gebündelten Datenpaketen](QA_PAKETBUENDEL.md)
untersuchen, wie sich die Zuordnung der installierten Pakete ändert,
wenn nur die erzeugten JavaScript-Dateien ausgeliefert werden.

Die [Reihe zu lokalen Yarn-Verweisen](QA_YARN.md) prüft in einem
Monorepo, ob sich gleich geschriebene Anfragen auch über verschachtelte
Installationen hinweg nach Anforderer und Paketversion unterscheiden lassen.
