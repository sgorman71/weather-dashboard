# Architecture

## Runtime

The application is a single Python standard-library HTTP server inside a Python 3.15 slim container. `app.py` serves the static front end and exposes small JSON endpoints. There is no database, build system, or frontend framework; provider settings and keys are stored as JSON on the local Docker data volume.

```text
Browser
  ├─ GET /api/location?id=...
  ├─ GET /api/geocode?q=...
  ├─ GET /api/forecast?lat=...&lon=...&tz=...&name=...
  ├─ GET /api/marine?lat=...&lon=...&tz=...
  ├─ Configured forecast-provider requests from app.py
  ├─ Open-Meteo marine requests from app.py
  └─ RainViewer JSON + radar tiles and Leaflet/OpenStreetMap assets in browser
```

## Backend

`app.py` contains:

- Location resolution through Open-Meteo geocoding, including numeric ID lookup.
- Forecast retrieval with daily weather, precipitation, sunrise/sunset, moonrise/moonset, moon phase, and hourly chart fields. The Sources tab configures enabled providers and order; the first enabled source is primary and later enabled sources are normalized fallbacks. Open-Meteo, WeatherAPI.com, NOAA/NWS, and Pirate Weather are supported. A provider response with fewer than ten daily entries is treated as insufficient coverage, so the next enabled provider is tried. If another provider supplies ten days, the response records the coverage-based fallback and the home screen displays it above the tabs. If none supplies ten days, the longest available response is used with an explicit coverage notice. If all enabled providers fail, the last successful forecast remains available and is marked stale.
- Marine retrieval with one previous context day plus ten forecast days. The previous day lets the client identify the first displayed day’s local tide extrema.
- In-memory caches retain forecast and marine responses for 15 minutes per location.
- No-cache response headers for static assets and API responses. Provider keys are supplied to the container at runtime through Compose or entered in the local Sources tab; keys are never sent to the browser or committed to the repository. The forecast endpoint retains an internal `force=1` query flag for diagnostics, but the front end does not use it for normal refreshes. Client forecast requests occur only when the selected location has no current forecast, saved source settings changed, or the forecast age meets the selected Refresh interval. Returning focus to the browser tab does not redraw or request the forecast. Dashboard view changes can redraw the forecast under the same data-refresh policy. The header shows the selected refresh interval and the active provider’s local last-updated timestamp.

An Open-Meteo marine response may contain `null` values for inland locations. The front end preserves those as missing values; it never converts them to zero. The Tide height chart is rendered only when enough real samples exist.

## Front end

- `static/index.html` defines the page shell, tabs, forecast/chart containers, and Radar controls.
- `static/app.js` loads data, renders forecast cards, builds charts, handles location search, refresh scheduling, moon cards, radar map state, and radar playback.
- The active provider attribution is rendered in the header metadata area above the view tabs with an outbound provider link and a local last-updated timestamp. The same area renders stale-data and coverage-fallback notices; its spacing keeps those messages visually separate from the tabs.
- The header shows the active provider attribution and formats the provider forecast’s `fetched_at` value with the browser’s local date and time.
- Favorites are stored in browser `localStorage` under `weather-favorites`; the current-location star and Favorites tab use the same numeric location IDs and coordinate fallback as the URL/location state. Selecting a favorite writes it to the current-location store, updates the URL, reloads forecast data, and returns to Forecast. Deletion only removes the saved entry and does not change the displayed location.
- Source settings are exposed through `GET`/`POST /api/sources` and are persisted in `/data/source-settings.json` on the named Docker data volume. The Sources tab renders each provider’s enabled state, key requirement, test result, and priority controls without exposing key values. Environment variables seed the settings on first start; a saved local setting takes precedence afterward.
- The Sources tab uses segmented provider cards with order controls, enabled checkboxes, masked key placeholders, per-provider Save/Test actions, and responsive layout rules. A saved source change marks the forecast dirty; returning to Forecast requests the updated provider order/settings and regenerates all charts. Every click on Forecast also redraws the cached presentation so canvases are measured and redrawn after the panel becomes visible, without requesting providers unless one of the data-refresh conditions is met. If the first load fails with no cache, the client opens Sources and shows a configuration warning.
- `static/icons.js` contains the weather icon rendering.
- `static/solar.js` computes chart day/night bands.
- `static/tooltips.js` owns synchronized chart hover, crosshairs, tooltip formatting, and collision avoidance.
- `static/styles.css` contains all layout, alignment, dark-theme styling, chart, forecast, moon, and radar rules.
- Page-level dark surfaces are shared by the forecast and moon tables, chart cards and legend gutters, the Favorites panel, and the Radar controls/legend. The radar map remains a separate map surface so its tile imagery is not altered by the page theme.

## Chart model

All charts use the same hourly timestamps and plot margins. Forecast and moon rows reserve the chart’s left axis gutter and right plot margin so columns align with chart day/night shading. The chart x-axis uses the same complete local-calendar-day bounds as those rows—from the first displayed midnight through the midnight after the last displayed day—so hourly data that begins partway through the first day does not progressively drift to the right. Temperature, precipitation, wind, and tide scales are data-driven; moisture and precipitation probability retain fixed percentage ranges.

### Axis scaling and formatting

`static/app.js` calculates each chart’s axis domain and label formatting together through `chartAxis()`. It returns the minimum, maximum, tick interval, tick count, and decimal precision used by the canvas renderer. This prevents small inch values such as `0.01–0.11 in` from collapsing into repeated `0.0`/`0.1` labels.

- Percentage charts keep a fixed `0–100` range.
- Precipitation and wind preserve a zero baseline while adding data-dependent headroom.
- Temperature and tide use padded data-derived ranges; tide may include negative values.
- Tick intervals use readable 1/2/2.5/5-style steps scaled by powers of ten.
- Decimal precision is derived from the tick interval, so small precipitation values retain enough places to remain distinct.
- The calculated range is shared by plotted values, Y-axis gridlines, the freezing-line test, and tooltip coordinate mapping.
- The precipitation probability and precipitation charts use monotone cubic visual smoothing between hourly samples; tooltip values remain the original hourly values and the curve cannot overshoot the sampled data.
- Filled chart series are rendered as separate contiguous polygons closed to their configured baseline, so missing samples cannot create a diagonal fill across an unrelated section of the chart. Cloud Cover therefore fills from 0% to its line without implying a second measure.
- Precipitation and hourly liquid precipitation tooltips use two decimal places in inches, matching the small-value data shown by the chart.
- The pointer crosshair is a dedicated explicitly stacked DOM overlay in medium grey, above the chart-data canvas and below the HTML tooltip badges. The chart wrapper is isolated so browser compositing cannot hide the line.

The tide chart maps marine hourly timestamps to forecast hourly timestamps. It converts heights to feet before rendering, uses a blue line without area fill, and participates in synchronized tooltips. If no usable tide samples exist, the chart is not added to the DOM.

## Radar model

Leaflet lazily renders an OpenStreetMap base layer and RainViewer radar tiles when the Radar tab is opened. RainViewer’s public JSON provides recent past frames and is cached client-side for five minutes. Each frame is loaded as a Leaflet tile layer; the last successful frame remains visible while a replacement loads, and stale pending layers are discarded. The selected location controls the map center. RainViewer tiles use their public native zoom limit while the Leaflet map remains zoomable and upscales the radar overlay beyond that limit. Metadata/tile failures produce a visible status while preserving the base map or last good radar frame.
