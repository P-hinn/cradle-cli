# Projektbeschreibung und Ausgangsbasis

## Abgrenzung des Untersuchungsgegenstands

Untersucht wird, welche npm-Paketversionen sich einem konkreten Satz lokaler
Ausgabedateien zuordnen lassen. Die Einheit ist ein Paket mit Version, in der
Analyse zusätzlich ein Installationsort. Eine kompilierte Datei kann Beiträge
mehrerer Pakete enthalten. Ein Paket kann Beiträge in mehreren Dateien haben.
Ein extern bereitgestelltes Paket kann zur Laufzeit erforderlich sein, auch
wenn es im untersuchten Verzeichnis fehlt.

Das Verfahren verarbeitet Daten bereits erfolgter Builds. Es lädt keine
Projektkonfiguration, führt keine Skripte oder Bundles des untersuchten
Projekts aus und entscheidet weder über Funktionsaufrufe noch über
Erreichbarkeit von Schwachstellen oder API-Migrationen. Es gibt keine
technische oder organisatorische Abhängigkeit von ReachScope.

## Bestandsaufnahme am 27.12.2026 vor der Implementierung

Referenz ist der lokal ausgecheckte Stand `v1.0.0`,
`79b10e64821d595457227c09a58c4b921572dc54` von P-hinn/cradle-cli.
Das Arbeitsverzeichnis war sauber. Der Bestand umfasst 325 versionierte
Dateien, darunter 78 unter `src/`, 194 unter `test/` und 12 JSON-Schemata.
Die Inventur umfasste auch Beispiele, CI, Releaseprozess, Spezifikation,
Sicherheitsregeln und die öffentliche Paketschnittstelle.

- Die Parser unter `src/core/resolve/` erzeugen aus npm, pnpm und beiden
  Yarn-Varianten einen gemeinsamen Graphen. Er hält den Installationsort,
  Arbeitsbereiche, Entwicklungskanten, die veröffentlichte Identität einer
  npm-Aliasinstallation und mehrfache Vorkommen auseinander. Bei virtuellen
  Installationen kann ein logischer Schlüssel den Dateipfad ersetzen.
- `src/cli/pipeline.ts` kann alternativ ein CycloneDX- oder SPDX-Dokument
  einlesen. Die vorhandenen acht Befehle behandeln Inventar, Schwachstellen,
  Ausnahmen, Meldungen, Lizenzen, Maßnahmen, Verlauf und Releasevergleiche.
  Es existiert keine Zuordnung von Ausgabepositionen zu Paketinstallationen.
- Die SBOM-Generatoren schreiben CycloneDX 1.6/1.7 und SPDX 2.3. Prüfsummen
  betreffen im Normalfall ein Paketarchiv. Sie belegen keine Identität mit
  einem transformierten Chunk. Der HTML-Bericht ist eigenständig, zweisprachig
  und enthält maschinenlesbare Daten. Der CLI-Einstieg trennt Regelverletzungen
  (1) von Werkzeugfehlern (2).
- Die Bibliothek exportiert ESM mit Typdeklarationen. Node ab 22.9 und die vier
  direkten Laufzeitabhängigkeiten sind die Kompatibilitätsbasis. Die bestehende
  CI prüft die Plattformen Linux, macOS und Windows. Ein lokaler Durchlauf auf
  macOS belegt für sich nur diese lokale Umgebung.

Das Ausgangsexperiment ist in [EXPERIMENT_LOG.md](EXPERIMENT_LOG.md) erfasst.
Der [Arbeitsplan](WORK_PACKAGES.md) trennt Versuche von Produktintegration.

## Aussagegrenzen

Eine nachvollziehbare technische Untersuchung ersetzt weder einen Nachweis
über die tatsächliche Auslieferung an Kunden noch Angaben zu Personal,
Kosten oder förderfähigen Tätigkeiten. Aus diesem Ordner folgt keine Aussage
über einen Förderanspruch. Die Bewertung des Stands der Technik ist eine
belegte Auswahl, keine vollständige Neuheitsrecherche.

## Wegweiser für die Nachprüfung

1. [Stand der Technik](STATE_OF_THE_ART.md) und
   [Fragestellungen](RESEARCH_QUESTIONS.md) grenzen die untersuchte
   Zuordnungsaufgabe ab.
2. [Technische Unsicherheiten](TECHNICAL_UNCERTAINTIES.md) und
   [Arbeitsplan](WORK_PACKAGES.md) beschreiben die anfänglichen
   Ungewissheiten und die zugehörigen Prüfungen.
3. [Methodik und Reproduktion](METHODOLOGY.md) erklären die
   [Versuchsskripte](lab/) und die [aufgezeichneten Daten](data/).
4. [Versuchsprotokoll](EXPERIMENT_LOG.md), [Ergebnisse](RESULTS.md)
   und [Grenzen](LIMITATIONS.md) trennen Beobachtung, Schlussfolgerung
   und noch offene Fragen.
5. Die [Implementierung](../src/core/build/), [Regressionstests](../test/build/)
   und [öffentliche Anleitung](../docs/artifact-analysis.md) ermöglichen
   den Abgleich von Versuchsverfahren und Produktverhalten.
