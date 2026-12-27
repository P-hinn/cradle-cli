# Stand der Technik und Abgrenzung

Auswahl der am 27.12.2026 konsultierten technischen Primärquellen und
einschlägiger Veröffentlichungen. Webseiten können sich ändern. Die lokal
gemessenen Versionen stehen im [Versuchsaufbau](METHODOLOGY.md).
Die Auswahl ist keine vollständige Literatur- oder Patentrecherche.

## Woher kann ein Herkunftsnachweis kommen?

Ein aufgelöster Installationsgraph liefert Identitäten und Kanten. Seine
Aussage hängt vom Paketmanager und der gewählten Sicht auf Entwicklungs-
und Produktionsabhängigkeiten ab. Die Auswahl von Einstiegspunkten, das
Entfernen ungenutzter Teile und die Auslagerung von Modulen finden an
anderer Stelle statt. Die [Webpack-Dokumentation zu Tree-Shaking](https://webpack.js.org/guides/tree-shaking/)
erläutert unter anderem die Rollen von verwendeten Exporten und
Nebenwirkungen. Ein Re-Export kann deshalb im Graphen zwischen zwei
Modulen liegen, ohne in der Ausgabe eigenen Nutzcode zu haben.

| Kanal | Bereits verfügbare Information | Offene Zuordnungsfrage |
| --- | --- | --- |
| [Vite-Manifest](https://vite.dev/guide/backend-integration) | Ausgabedateien, Einstiegspunkte, statische und dynamische Importe sowie zugehörige Ressourcen | Welche Moduldateien haben nach Optimierung einen eigenen Beitrag? |
| [esbuild-Metafile](https://esbuild.github.io/api/#metafile) | Eingaben und auf Ausgaben bezogene `bytesInOutput` | Passt der Datensatz zur vorliegenden Datei, insbesondere nach Nachbearbeitung? |
| [Rollup-Ausgabe](https://rollupjs.org/plugin-development/#generatebundle) | Module je Chunk, gerenderte Länge, Exportinformationen und Fassade | Hat ein späterer Verarbeitungsschritt den Beitrag verändert? |
| [Webpack-Statistik](https://webpack.js.org/api/stats/) | Zuordnungen zwischen Modulen, Chunks und Dateien, einschließlich verschachtelter Module bei entsprechendem Export | Was bleibt nach Zusammenfassung und Minimierung von einem Mitglied des Chunks übrig? |
| [ECMA-426](https://tc39.es/ecma426/) | Quellnamen, optionale Quellinhalte, Abbildungssegmente und Abschnitte einer Source Map | Verweist ein gültiger Abschnitt auf eine tatsächliche Position der vorliegenden Datei? Welche Installation ist gemeint? |

Die Formate unterscheiden sich in ihrer Aussageeinheit. Eine Ausgabelänge
in Rollup wird deshalb nicht als Zahl ausgelieferter UTF-8-Bytes mit
esbuild addiert. Eine gültige Map-Version, ein Quellenname und eine
vorhandene Datei sind noch keine abgeglichene Position. Die Spezifikation
beschreibt die Abbildung. Sie beglaubigt weder den Ersteller noch den Bezug
zur konkreten npm-Version.

## Vorhandene Werkzeuge

- Das [CycloneDX Webpack Plugin](https://github.com/CycloneDX/cyclonedx-webpack-plugin)
  erstellt bereits bei der Kompilierung eine SBOM anhand der Verbindungen
  von Webpack. Das ist der nächstliegende Vergleich für den Webpack-Teil.
  Eine Aussage zum ursprünglichen Build-Vorgang muss nicht deckungsgleich mit
  dem hier definierten Verbleib der Testwerte sein.
- [Syft](https://oss.anchore.com/docs/capabilities/javascript/) katalogisiert
  JavaScript-Pakete anhand von Paketdaten. Das [cdxgen-Projekt](https://github.com/cdxgen/cdxgen)
  erzeugt CycloneDX-Inventare unter anderem für JavaScript-Projekte. Gemessen
  wurden ausschließlich zwei definierte Eingabesichten. Bei cdxgen waren
  Installation, Babel-Auswertung und rekursive Projektsuche deaktiviert.
  Der Versuch erfasst weder sämtliche Betriebsarten noch Containeranalysen.
- Die [CycloneDX-JSON-Referenz](https://cyclonedx.org/docs/1.6/json/) und das
  [Schema](https://github.com/CycloneDX/specification/blob/master/schema/bom-1.6.schema.json)
  sehen Fundorte als `evidence.occurrences` vor. Ergänzende Cradle-Angaben
  stehen in benannten Eigenschaften. In [SPDX 2.3](https://github.com/spdx/spdx-spec/blob/v2.3/chapters/package-information.md)
  ist ein Paketkommentar möglich. Die darin gespeicherte Cradle-Struktur
  ist eine eigene Konvention. Schema-Validierung prüft die Darstellbarkeit
  und keine tatsächliche Herkunft.

## Forschung zu JavaScript-Bundles

[Jack-in-the-box (CCS 2023)](https://www.staicu.org/publications/ccs2023.pdf)
untersucht die Erkennung und teilweise Rekonstruktion gebündelter
JavaScript-Programme auf Webseiten. Damit ist der Verlust sichtbarer
Komponentengrenzen durch Bundling bereits ein untersuchter Gegenstand.
[Debun (ASE 2025)](https://conf.researchr.org/details/ase-2025/ase-2025-papers/3/Debun-Detecting-Bundled-JavaScript-Libraries-on-Web-using-Property-Order-Graphs)
untersucht die Erkennung von Bibliotheken und Versionen über Merkmale auf
Funktionsebene. Die dort gemessenen Kennzahlen lassen sich wegen
unterschiedlicher Eingaben, Zielgrößen und Stichproben hier nicht als
Vergleichswerte übernehmen. Funktionssemantik, Laufzeitbeobachtung und der
Aufbau eines Bibliothekskorpus gehören nicht zum Versuchsaufbau.

## Eigene Fragestellung

Der untersuchte Unterschied zum Ausgangsstand von Cradle ist die
gemeinsame Entscheidung über ein **bestimmtes lokales Ausgabeverzeichnis**
bei teils fehlenden, abgekürzten oder widersprüchlichen Zuordnungen.
Prüfbar sind insbesondere die Verlustfälle gegenüber einzelnen Kanälen,
die Behandlung verschiedener Versionen im gleichen Dateibaum und der
Zielkonflikt zwischen Fehlzuordnung und Enthaltung. Ob hierin ein über den
bekannten Stand hinausgehender Erkenntnisgewinn liegt, ist anhand der
[Ergebnisse](RESULTS.md), [Einschränkungen](LIMITATIONS.md) und weiterer
Vergleichsarbeit zu bewerten. Allein die Existenz eines gemeinsamen
Adapters oder eines neuen CLI-Befehls belegt das nicht.

Die [Hilfen der BSFZ](https://www.bescheinigung-forschungszulage.de/hilfen-zur-antragstellung)
und die [FAQ](https://www.bescheinigung-forschungszulage.de/faq) dienen zur
Orientierung bei der Trennung von Erkenntnisfrage, technischen
Unwägbarkeiten und planmäßiger Durchführung. Dieses Verzeichnis enthält
technische Befunde, keine Entscheidung zu diesen Kriterien.
