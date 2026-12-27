# Technische Unsicherheiten vor dem Prototyp

| Unsicherheit | Beobachtbares Gegenbeispiel | Geplanter Test und Reaktion |
| --- | --- | --- |
| Ein Parser verwechselt Auflösung mit Auslieferung | Installiertes Paket ist unbenutzt | Separater Lockfile-Vergleich, fehlende Treffer offenlassen |
| Ein Modul wurde durchgereicht oder entfernt | Ein Fassadenmodul importiert nur einen anderen Anbieter | Re-Export, keine Zurechnung von Kindbytes an den Importeur |
| Ein Eintrag beschreibt die Eingabe, keine ausgegebene Position | Verwaiste Map, leere Mappings, falscher Dateiname, geänderte Dateigröße | Dateibezug und dekodierte Positionen kontrollieren |
| Namensgleichheit reicht für die Version nicht aus | Alias, virtuelle Installation oder Kopien unter verschiedenen Eltern | Exakte Pfade und Versionshinweise vor Namensabgleich, sonst Enthaltung |
| Wegoptimierung eines Moduls wird auf ein Paket übertragen | Anderer Chunk enthält ein zweites Modul desselben Pakets | Modul- und Chunkbezug bis zur Aggregation erhalten |
| Ein externer Import wird mit Abwesenheit verwechselt | Externer Import und eingebettete Kopie in einem anderen Chunk | Abgeschlossenen Untersuchungsumfang gesondert kennzeichnen |
| Zwei Quellen widersprechen sich | Einem Beitrag von null Bytes stehen gültige Abbildungspositionen gegenüber | Konflikt offenlegen und die betroffene Aussage zurückhalten |
| Zwei Herkunftskanäle sind abhängig | Fehler des Bundlers steht in Metadaten und Map | Keine Multiplikation von Wahrscheinlichkeiten, Bindungsstärke pro Signal nennen |
| Eine Testreferenz misst nur sich selbst | Sollwert stammt aus dem gleichen Modulgraphen wie die Vorhersage | Getrenntes Orakel an den erzeugten Ausgabedateien |

Die Zuordnung einer bearbeiteten, gleich langen Datei zu einer veralteten
Source Map ist prinzipiell nicht allein über Pfad und Position entscheidbar.
Eine spätere Integritätskontrolle kann Änderungen gegenüber einer gespeicherten
Momentaufnahme feststellen. Die Herkunft der ersten Aufnahme bleibt eine
Vertrauensannahme.

## Nach Abgleich mit den Beobachtungen

| Beobachtung | Verbleibende Ungewissheit |
| --- | --- |
| E01 und E06 zeigen, dass Nutzwerte ohne eigene Map-Position überleben können. Bei komplementären Lücken fand die Kombination 38 von 52 Sollbeiträgen. | Ohne weiteren Ursprungskanal lassen sich die restlichen Beiträge nicht verlässlich identifizieren. |
| E02 zeigt verschachtelte Webpack-Module mit gleichzeitigem Einzel- und Elternbezug. | Ein gefilterter Statistikexport kann entscheidende Elternbezüge verlieren. |
| E06 und E08 zeigen Adaptercode an einer Re-Export-Grenze. | Welcher Anteil dem Paket oder dem Bundler zugerechnet wird, hängt vom Messziel ab. |
| E04 und E11 zeigen, wann der lokale Bytevergleich Versionsmehrdeutigkeit auflösen kann. | Bei bytegleichen Modulen und verfälschtem eindeutigem Pfad bestätigen beide Verfahren die falsche Version. |
| E11 zeigt vier erkannte Änderungen gegenüber einer vorherigen Aufnahme trotz vier falschen Erstzuordnungen. | Ein aus denselben Daten abgeleiteter Hash kann die Herkunft der Erstaufnahme nicht bestätigen. |

Die Zuordnung der Beobachtungen folgt dem [Versuchsprotokoll](EXPERIMENT_LOG.md).
Das [Ergebnisdokument](RESULTS.md) enthält auch die Gegenbeispiele und
Fallzahlen.
