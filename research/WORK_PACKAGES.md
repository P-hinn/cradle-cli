# Arbeitsplan vom 27.12.2026

Der Plan entstand nach der Bestandsaufnahme und vor dem ersten Prototyp.
Die Reihenfolge ist technisch motiviert. Tatsächliche Ausführung und
Abweichungen stehen im [Versuchsprotokoll](EXPERIMENT_LOG.md).

| Paket | Arbeit und überprüfbares Ergebnis | Einordnung |
| --- | --- | --- |
| 0 | Referenzcommit, Architektur, Kompatibilitätsgrenzen und Ausgangstests erfassen | Vorbereitung |
| 1 | Getrennte Zustände für Herkunft und Auslieferung, Herkunft der Einzelsignale, Konflikt- und Enthaltungsregeln festlegen. Fälle mit mehrdeutigen Versionen konstruieren | Methodik |
| 2 | Einen vollständigen Pfad für Vite und esbuild entwickeln. Manifest und Ausgabebeiträge, dekodierte Map-Segmente und lokale Dateiinhalte auf Paketinstanzen abbilden. Ergebnisse über CLI, JSON, HTML und SBOM prüfen | Prototyp und Versuche |
| 3 | Rollup- und Webpack-Daten auf dasselbe Zwischenformat abbilden. Verschachtelte Module, dynamische Chunks, externe Kanten und Nullbeiträge gezielt gegenprüfen | Übertragbarkeit |
| 4 | Artefakte erneut verifizieren, Builds vergleichen und SBOM-Qualität messbar machen. Schema- und Kompatibilitätstests ergänzen | Produktintegration und Prüfinstrumente |
| 5 | Kontrollierte Projekte mit unabhängigen Sollwerten erzeugen. Vier Verfahren auf Entwicklungsfällen vergleichen, danach mit eingefrorener Methode auf separaten Fällen prüfen. Referenzwerkzeuge separat ausführen | Experimente und Auswertung |
| 6 | Fehlversuche, Grenzen und offene Fragen festhalten. Bestehende Gate-Prüfungen, Schema- und Pakettests durchführen, öffentliche Dokumentation aktualisieren | Dokumentation und Qualitätssicherung |

Routinearbeiten wie CLI-Verdrahtung, Formatierung, Übersetzungen,
Paketprüfung oder README-Pflege sind als solche zu betrachten. Die Tabelle
enthält weder eine Zurechnung von Arbeitszeit noch eine Einstufung für eine
steuerliche Geltendmachung.

## Zuordnung der tatsächlich erstellten Nachweise

| Paket | Nachweis | Einordnung im Versuchsprotokoll |
| --- | --- | --- |
| 0 | [Ausgangszustand](PROJECT_DESCRIPTION.md) und Vergleich mit demselben Referenzcommit | E00, E09 |
| 1 | [Entscheidungsregeln](../src/core/build/decision.ts), [Identitäten](../src/core/build/identity.ts), [Zuordnung im Chunk](../src/core/build/corroborate.ts) | E01, E04, E11 |
| 2 | [Prototyptests](../test/build/prototype.test.ts), [CLI-Tests](../test/cli/analyze-build.test.ts) und [Beispiel](../examples/artifact-analysis/) | E01 |
| 3 | [Adapter](../src/core/build/adapters/) und [Gegenbeispiele](../test/build/adapters.test.ts) | E02, E08 |
| 4 | [Prüfung und Vergleich](../test/cli/build-review.test.ts), [Abdeckung](../test/build/distribution.test.ts) | E09, E11 |
| 5 | [Versuchsaufbau](METHODOLOGY.md), [Daten](data/) und [Auswertung](RESULTS.md) | E03 bis E08, E10, E11, E13 |
| 6 | [Aussagegrenzen](LIMITATIONS.md), [Anleitung](../docs/artifact-analysis.md), [Änderungsprotokoll](../CHANGELOG.md) und [Paketprüfung](../scripts/smoke-package.mjs) | E09, E11, E12, E14 |

Die Unterscheidung von Bytegleichheit und gleicher Klassifikation ergab
sich aus dem fehlgeschlagenen Wiederaufbau in E04. Der lokale
Quellvergleich D+ kam als Zusatzverfahren vor der Validierung hinzu.
Der Größenversuch und die Gegenproben E11 wurden erst nach Sichtung der
Ergebnisse ergänzt. Sie erweitern die untersuchten Randbedingungen und
werden getrennt ausgewiesen.
