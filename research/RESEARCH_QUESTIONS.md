# Forschungsfragen und vorab festgelegte Erwartungen

1. Wie ändern sich Präzision und Sensitivität auf Ebene der Paketversion,
   wenn ein Lockfile nur noch die Kandidaten liefert und Beiträge aus
   Build-Daten und gültigen Map-Segmenten hinzukommen? Erwartung ist eine
   höhere Präzision gegenüber dem Lockfile bei möglichem Verlust an Recall.
2. Erhöht die Zusammenführung den F1-Wert gegenüber dem jeweils besten
   einzelnen Herkunftskanal? Ein Gleichstand oder ein niedrigerer F1-Wert
   widerlegt einen strikten Vorteil im betreffenden Datensatz.
3. Welche Informationen unterscheiden zwei Installationen desselben Namens?
   Erwartung ist, dass eine explizite Enthaltung bei unzureichender
   Pfadauflösung Fehlzuordnungen reduziert, aber den ungeklärten Anteil erhöht.
4. Bleiben die Zuordnungen nach Minifizierung, Code-Splitting, indirekten
   Exporten und Wechsel des Bundlers erhalten? Ein einziger belegter
   Gegenfall widerlegt eine allgemeine Invarianz.
5. Was kostet die Untersuchung der Ausgabepositionen zusätzlich? Gemessen
   werden Prozesslaufzeit, maximaler residenter Speicher und die
   Wiederholbarkeit der inhaltlichen Ergebnisse.

Das Ausbleiben eines Treffers ist in keiner Hypothese ein Beweis für
Abwesenheit. Fälle ohne belastbares Urteil bleiben in den Nennern der
Auswertung. Die Validierungsprojekte werden getrennt von den Fällen zur
Regelentwicklung behandelt.
