# Shelly Rollläden für Home Assistant

Automatische Rollladen-Ansicht für Shelly. Sie erkennt **Shelly Plus 2PM, Pro 2PM, 2PM Gen3/Gen4 und Wave 2PM** (sowie Shelly 2.5) im Cover-Modus.
Das Layout entspricht der [Homematic-Raumklima-Strategy](https://github.com/hermi29580/homeassistant-homematic-raumklima-strategy): ein Abschnitt pro Etage, darin eine Kachel pro Rollladen.
Darüber steht eine Übersichtskarte im selben Stil mit Gruppensteuerung und Szenen.

Jede Kachel zeigt:

- Bereichssymbol (in Primärfarbe) und Raumname; bei mehreren Rollläden im Raum zusätzlich den Rollladennamen
- Position in %, groß
- Zustand, letzte Änderung und gegebenenfalls Lamellenstellung, klein und rechts
- Auf, Stopp und Ab sowie die aktuelle Leistung des Shelly
- einen Positionsbalken; Antippen oder Ziehen setzt die Position (in 5-%-Schritten)

Ein Tippen auf die Kachel öffnet die Rollladensteuerung. Ein oranger Rand und ein oranger Balken zeigen einen fahrenden Rollladen.
Weitere Abhängigkeiten gibt es nicht.

![Beispiel: Rollladen-Ansicht mit drei Etagen](https://raw.githubusercontent.com/hermi29580/homeassistant-shelly-rolladen-strategy/main/docs/screenshot.png)

## Installation

### Über HACS (benutzerdefiniertes Repository)

1. HACS → ⋮ → **Benutzerdefinierte Repositories**
2. `https://github.com/hermi29580/homeassistant-shelly-rolladen-strategy` eintragen, Typ **Dashboard**
3. „Shelly Rollläden“ herunterladen und die Seite neu laden

### Manuell

1. `shelly-covers-strategy.js` nach `/config/www/` kopieren
2. Einstellungen → Dashboards → ⋮ → **Ressourcen** → hinzufügen:
   `/local/shelly-covers-strategy.js?v=4`, Typ **JavaScript-Modul**

## Verwendung

Als Ansicht in einem bestehenden Dashboard (Raw-Konfigurationseditor):

```yaml
views:
  - title: Rollläden
    path: rolllaeden
    icon: mdi:window-shutter
    strategy:
      type: custom:shelly-covers
```

Oder als eigenes Dashboard; dann kommt zusätzlich die Ansicht „Technik“ mit Leistung, Temperatur, Firmware und allen Entitäten je Gerät dazu:

```yaml
strategy:
  type: custom:shelly-covers
```

### Szenen in der Übersichtskarte

```yaml
    strategy:
      type: custom:shelly-covers
      scenes:
        - scene.morgens
        - entity: script.beschattung_sued
          name: Südseite
          icon: mdi:sun-angle
```

Szenen und Skripte werden eingeschaltet, Automationen ausgelöst und Buttons gedrückt.

### Beschattung nur für bestimmte Rollläden

Standardmäßig fährt „Beschatten“ alle Rollläden auf `shade_position`. Mit `beschattung` legst du fest, welche es sein sollen.
Möglich sind Labels (ID oder Name), Bereich-IDs und Cover-Entitäten, auch gemischt:

```yaml
    strategy:
      type: custom:shelly-covers
      shade_position: 30
      beschattung: [süd]                      # alle Rollläden mit dem Label „Süd“
      # beschattung: [wohnzimmer, buero]      # oder ganze Räume
      # beschattung: [cover.kueche, cover.wohnzimmer_terrasse]
```

Das Label vergibst du unter *Einstellungen → Geräte & Dienste → Entitäten*: Rollladen auswählen → ⋮ → *Label hinzufügen*.
Neue Rollläden auf der Südseite brauchen dann nur das Label; die Konfiguration bleibt gleich.

## Optionen

| Option | Standard | Beschreibung |
|---|---|---|
| `title` | `Rollläden` | Titel der Übersichtskarte |
| `banner` | `true` | Übersichtskarte anzeigen |
| `scenes` | `[]` | Szenen-Buttons in der Übersichtskarte (siehe oben) |
| `shade_position` | `30` | Position für „Beschatten“ |
| `beschattung` | alle | Labels, Bereiche oder Covers, die „Beschatten“ fährt (siehe oben) |
| `spalten` | `6` | Breite der Kacheln: `6` heißt 2 pro Zeile, `4` heißt 3 pro Zeile |
| `max_spalten` | `3` | Maximale Anzahl der Abschnitte nebeneinander |
| `etagen_aufsteigend` | `false` | `true` sortiert die Etagen von unten nach oben |
| `ausschliessen` | `[]` | Bereich-IDs oder Cover-Entitäten, die nicht angezeigt werden |
| `include` | `[]` | Zusätzliche Covers, auch ohne Shelly (z. B. über MQTT) |
| `include_shelly_25` | `true` | Shelly 2.5 mit erkennen |
| `include_all_shelly` | `false` | Jedes Shelly-Cover erkennen (z. B. Pro Dual Cover PM) |
| `tech_view` | `true` | Nur beim Dashboard: Ansicht „Technik“ anlegen |

## So werden die Rollläden zugeordnet

- **Erkennung:** `cover.*`-Entitäten der Shelly-Integration (oder vom Hersteller „Shelly“), deren Gerätemodell ein 2PM ist. Ausgeblendete Entitäten werden übersprungen.
- **Raum:** der Bereich der Entität, sonst der Bereich des Geräts. Die Etage kommt aus dem Bereich.
- **Etagen:** von oben nach unten, wie bei Homematic. Rollläden ohne Etage oder Bereich landen unter „Weitere Räume“.
- **Leistung:** der Leistungssensor desselben Shelly-Geräts.

## Die Karten einzeln

```yaml
- type: custom:shelly-cover-card
  entity: cover.wohnzimmer
  name: Wohnzimmer        # optional
  icon: mdi:sofa          # optional
  power_entity: sensor.x  # optional; wird sonst automatisch gefunden (false = aus)

- type: custom:shelly-cover-hero-card   # ohne entities werden alle Shelly-2PM-Covers erkannt
  title: Rollläden
  shade_position: 30
  scenes: [scene.morgens]
```

## Wenn nichts erkannt wird

- Prüfe, ob der Shelly im **Cover-Modus** ist (im Switch-Modus gibt es keine `cover.*`-Entität).
- Bei MQTT-Geräten trägst du die Rollläden unter `include:` ein.

## Lizenz

MIT
