# Grenzen, Gegenbeispiele und offene Fragen

## Welche Aussage derzeit tragfähig ist

Der Befund betrifft das ausgewählte Verzeichnis zum Zeitpunkt der
Messung. Ein Treffer verbindet eine Installation oder einen identifizierten
Paketordner mit einer lokalen Ausgabe unter den beschriebenen
Vertrauensannahmen. Ein Treffer beantwortet weder, ob ein Chunk jemals
geladen wurde, noch ob eine bestimmte Funktion enthalten, erreichbar oder
verwundbar ist. Betriebsumgebung, externe Dienste, später nachgeladene
Dateien und der Transport zu Kunden sind eigene Untersuchungsgegenstände.

### Herkunft und Vertrauensgrenzen

- Die erste Momentaufnahme ist nicht signiert. Eine gültige, aber veraltete
  oder manipulierte Map kann zu einer anderen gleich langen Datei passen.
  Der spätere Prüfsummenvergleich schützt gegen unbemerkte Änderungen
  *relativ zu einer vertrauenswürdigen Aufnahme*. Er authentifiziert keinen
  Hersteller. Gleichzeitige Änderungen während der Messung sind zu vermeiden.
- `ARTIFACT_CONFIRMED` bedeutet einen Nachweis nach den operationalisierten
  Regeln. Der CommonJS-Re-Export aus der Validierung zeigt, dass selbst
  belegte Positionen nur von einem Werkzeug erzeugten Verbindungscode
  repräsentieren können. Vollständigkeit des ursprünglichen Pakets oder
  eine semantische Wirkung der Fundstelle folgen daraus nicht.
- Metadaten und Map stammen oft aus derselben Verarbeitung. Sie können
  gemeinsam falsch sein. Die drei Vertrauensstufen sind Begründungsklassen
  und keine kalibrierten Wahrscheinlichkeiten.
- Eine explizite externe Abhängigkeit kann außerhalb des Verzeichnisses
  weiter benötigt werden. Die Vollständigkeitsangabe des Anwenders ist
  eine zusätzliche Voraussetzung. Die Engine kann ausgelassene, nicht
  gekennzeichnete Datensätze nicht sicher entdecken.
- Die ausgegebene Artefakt-SBOM kann eine **echte Teilmenge** der
  ausgelieferten Pakete sein. Eine leere Artefakt-SBOM kann fehlende
  Herkunftsdaten bedeuten. Lizenzen und Paketprüfsummen beziehen sich
  auf aufgelöste Pakete. Eine fehlende Beobachtung begründet weder
  Entwarnung für Schwachstellen noch eine VEX-Rechtfertigung.

### Technische Reichweite

- Die Engine liest lokale Dateien und unterstützte JSON-Exporte bereits
  ausgeführter Builds. Ohne Herkunftsdaten bleibt minifizierter JS-Code
  im Regelfall offen. Es gibt keinen Abgleich mit einem Register aller
  bekannten Pakete und keine Identifikation anhand semantischer Funktionen.
  Dateinamen oder Lizenzbanner allein sind kein belastbarer Nachweis.
- Die Abbildung berücksichtigt JS- und CSS-Positionen, lokale externe und
  eingebettete Maps sowie eingebettete Indexabschnitte. Sie implementiert
  keine vollständige Browser-Ausführung oder URL-Auflösung. Remote-Maps,
  fremde Abschnittsdateien und im Code als String verpackte Maps werden
  nicht geladen. WebAssembly, native Erweiterungen und Archive werden
  nicht in npm-Ursprungsmodule zerlegt. Solche Dateien können dennoch in
  die Integritätsprüfung eingehen.
- Verkürzte, virtuelle oder überschriebene Quellen können mehrere
  Installationen bezeichnen. Eine Namenszuordnung bei nur einem bekannten
  Kandidaten kann eine im Lockfile fehlende Kopie übersehen. Ein korrekter
  Alias oder eine Arbeitsbereichsauflösung ist abhängig von den
  verfügbaren Pfad- und Manifestangaben. Insbesondere virtuelle
  Paketmanagerpfade sind nicht immer eindeutig rekonstruierbar.
- In der Hauptstudie war der optionale Inhaltsabgleich auf kontrollierte
  lokale npm-Pfade bei Mehrfachinstallationen beschränkt. Die spätere
  Erweiterung auf pnpm und Yarn ist [gesondert geprüft](QA_PRUEFUNG.md).
  Identischer Code mehrerer
  Versionen, fehlende Dateien, Loader-Transformationen, abweichende
  Zeilenenden und fehlendes `sourcesContent` können eine Entscheidung
  verhindern. Ein lokal nachträglich ersetzter Kandidat kann irreführen.
  Auch die [zusätzliche Versionsprüfung](QA_VERSIONEN.md) kann bei
  übereinstimmenden falschen Pfaden und identischen Quelldateien eine
  falsche Version bestätigen. Eine fehlende oder unvollständige
  Installation kann zu weniger Bestätigungen führen.
- Die CLI fordert ein Projektmanifest. Die Dateigrenzen und das Verhalten
  bei Symlinks stehen im [Bedienleitfaden](../docs/artifact-analysis.md).
  Ein Artefakt muss gegebenenfalls zuvor in ein isoliertes, lesbares
  Verzeichnis überführt werden. Eine geänderte Auswahl ändert den
  Geltungsbereich einer Ausschlussaussage.
- Abgeschnittene Abhängigkeitsketten in der bestätigten Teilmenge werden
  nicht durch erfundene direkte Kanten aufgefüllt. Das kann bei
  `sbom-quality` zu einem offenen Verbindungsnachweis führen. Für SPDX
  sind zusätzliche Provenienzdetails eine Cradle-Konvention. Fremdwerkzeuge
  müssen diese nicht auswerten.

### Aussagekraft der Versuche

1. Ein Entwicklungsprojekt und drei getrennte Validierungsprojekte sind
   eine kleine, gezielt konstruierte Auswahl. 100 Auswertungssichten
   entsprechen nicht 100 voneinander unabhängigen Projekten. Gepaarte
   Versuche benutzen dieselben Module. Die angegebenen Werte sind
   deskriptiv. Es gibt keine statistische Hochrechnung, extern beauftragte
   Validierung oder Aussage über die Häufigkeit dieser Fehler im Feld.
2. Die kontrollierten Fehler wurden bewusst erzeugt. Wie oft verkürzte
   Pfade oder widersprüchliche Exporte in der Praxis auftreten, ist
   unbekannt. Die Mischung aus Originalen und Kontrollen beeinflusst
   die aggregierten F1-Werte. Die getrennten Gruppen bleiben maßgeblich.
3. Das Orakel misst den Verbleib künstlicher Nutzwerte. Es übersieht
   gegebenenfalls Adaptercode ohne eigenen Wert. Es erfasst nicht alle
   Formen von Optimierung oder Transformationsresten. Die unterschiedlichen
   Textwerte erleichtern D+ den Bytevergleich. Im Hauptversuch gab es bei D+
   keine Versionsfehler. In der anschließenden Gegenprobe mit identischen
   Modulbytes und falschen Pfaden gab es vier.
4. Die quantitative Untersuchung nutzt kontrollierte npm-Lockfiles der
   Version 3. Andere Paketmanager sind über die vorhandenen Resolver und
   Funktionstests abgedeckt. Es liegt keine gleichwertige Messreihe für
   pnpm oder Yarn vor. Die Bundlerversionen und Exporte sind festgelegt.
5. Die externe Gegenüberstellung verwendet nur Webpack-Projekte und zwei
   Eingabesichten für Syft und cdxgen. Die Programme beantworten teilweise
   andere Fragen. Die gewählten Schalter beschränken ihre Möglichkeiten.
   Die Ergebnisse erlauben keine Aussage über andere Betriebsarten.
6. Die Laufzeittabellen stammen von einem Rechner unter macOS. Die
   Linux-Gegenprobe nutzte einen lokalen Container auf demselben Rechner.
   Es gab keine unabhängige Hardwarestichprobe. Drei Messungen pro Fall erlauben
   nur eine grobe Beschreibung der Streuung. RSS enthält die Laufzeitumgebung.
   Der ergänzende Größenversuch mit vielen kleinen, flach angeordneten
   Modulen bildet keine großen Produktions-Bundles mit tiefen Abhängigkeiten ab.

## Prüffähige Anschlussfragen

- Lassen sich vom Bundler erzeugte Adapterpositionen über zusätzliche
  Modul- oder Transformationsprotokolle von eigenen Beiträgen trennen,
  ohne Funktionen semantisch auszuwerten? Ein Folgeversuch sollte vorab
  getrennte Sollwerte für Nutzwerte, Adapter und reine Fassaden festlegen.
- Wie häufig sind bytegleiche Module in tatsächlichen Versionspaaren?
  Die [Gegenprobe](data/controls.json) belegt den Fehler bei identischem
  Inhalt und falschem eindeutigem Pfad in vier Bundlern. Ihre Häufigkeit
  in realen Projekten ist unbekannt.
- Welche Bindung zwischen nachbearbeitetem Chunk, Map und Build-Auszug
  kann der Build-Ersteller selbst nachweisbar bereitstellen? Die Kontrolle
  mit gleich langen Nutzlasten ergab vier falsche Bestätigungen. Ein
  Folgeversuch könnte extern beglaubigte Erzeugungsnachweise einbeziehen.
- Halten die Ergebnisse auf freigegebenen, vorher nicht zur Entwicklung
  verwendeten realen Projekten mit unabhängigen Herkunftsbelegen? Die
  nächste Untersuchung sollte Projekte vorab trennen, Paketmanager
  variieren und dieselben Quellen gezielt mit mehreren Konfigurationen
  auswerten. Es wurde hierfür kein fremder Projektcode ausgeführt.
