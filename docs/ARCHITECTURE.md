# Architecture

## Runtime

The application is a single Python standard-library HTTP server inside a Python 3.12 slim container. `app.py` serves the static front end and exposes small JSON endpoints. There is no database, build system, frontend framework, or API-key store.

```text
Browser
  ├─ GET /api/location?id=...
  ├─ GET /api/geocode?q=...
  ├─ GET /api/forecast?lat=...&lon=...&tz=...&name=...
  ├─ GET /api/marine?lat=...&lon=...&tz=...
  ├─ Open-Meteo forecast/marine requests from app.py
  └─ RainViewer JSON + radar tiles and Leaflet/OpenStreetMap assets in browser
```

## Backend

`app.py` contains:

- Location resolution through Open-Meteo geocoding, including numeric ID lookup.
- Forecast retrieval with daily weather, precipitation, sunrise/sunset, moonrise/moonset, moon phase, and hourly chart fields.
- Marine retrieval with one previous context day plus ten forecast days. The previous day lets the client identify the first displayed day’s local tide extrema.
- Ten-minute in-memory caches for forecast and marine responses.
- No-cache response headers for static assets and API responses.

An Open-Meteo marine response may contain `null` values for inland locations. The front end preserves those as missing values; it never converts them to zero. The Tide height chart is rendered only when enough real samples exist.

## Front end

- `static/index.html` defines the page shell, tabs, forecast/chart containers, and Radar controls.
- `static/app.js` loads data, renders forecast cards, builds charts, handles location search, refresh scheduling, moon cards, radar map state, and radar playback.
- `static/icons.js` contains the weather icon rendering.
- `static/solar.js` computes chart day/night bands.
- `static/tooltips.js` owns synchronized chart hover, crosshairs, tooltip formatting, and collision avoidance.
- `static/styles.css` contains all layout, alignment, dark-theme styling, chart, forecast, moon, and radar rules.

## Chart model

All charts use the same hourly timestamps and plot margins. Forecast and moon rows reserve the chart’s left axis gutter and right plot margin so columns align with chart day/night shading. Temperature, precipitation, and wind scales are data-driven; moisture and precipitation probability retain fixed percentage ranges.

The tide chart maps marine hourly timestamps to forecast hourly timestamps. It fills to the chart baseline and participates in synchronized tooltips. If no usable tide samples exist, the chart is not added to the DOM.

## Radar model

Leaflet renders an OpenStreetMap base layer and RainViewer radar tiles. RainViewer’s public JSON provides recent past frames. Each frame is loaded as a Leaflet tile layer; animation keeps the current layer visible while preloading the next layer, then crossfades and removes the old layer. The selected location controls the map center. Radar state is client-side and refreshed whenever the dashboard reloads.
