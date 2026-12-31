# Local Weather Dashboard

A self-hosted weather dashboard for a selected location. It presents a Weather Underground-inspired 10-day forecast using configurable public weather providers, with synchronized interactive charts, moon information, modeled tides where available, and a RainViewer radar view.

<p align="center">
  <a href="https://github.com/sgorman71/weather-dashboard/actions/workflows/ci.yml"><img alt="validate and publish status" src="https://img.shields.io/github/actions/workflow/status/sgorman71/weather-dashboard/ci.yml?branch=main&amp;label=validate%20and%20publish"></a>
  <a href="https://github.com/sgorman71/weather-dashboard/pkgs/container/weather-dashboard"><img alt="image GHCR" src="https://img.shields.io/badge/image-GHCR-007ec6"></a>
  <a href="LICENSE.md"><img alt="license Personal Use" src="https://img.shields.io/badge/license-Personal%20Use-5555aa"></a>
</p>

The project is intentionally local and personal-use oriented. Open-Meteo is the primary forecast source by default; WeatherAPI.com, NOAA/NWS, and Pirate Weather can be enabled and reordered in the Sources tab. The first enabled provider is primary and later enabled providers are fallbacks.

## Screenshots

These examples use San Francisco, California (`?id=5391959`) and show the responsive dashboard at a wide desktop viewport. The screenshots reflect the current Forecast, Radar, Favorites, and Sources tabs, including the page-matched dark panels and current chart presentation.

### Forecast overview

![San Francisco forecast overview](docs/images/san-francisco-forecast-overview.png)

The overview shows the location controls, favorite star, 10-day forecast cards, aligned day/night chart bands, synchronized graphs, and moon phase row.

### Forecast charts

![San Francisco forecast charts](docs/images/san-francisco-forecast-charts.png)

The chart view includes smoothly interpolated precipitation probability and totals, wind-speed direction arrows, tide height in feet where available, and the moon phase cards below the charts.

### Radar

![San Francisco radar view](docs/images/san-francisco-radar.png)

The Radar tab provides recent RainViewer frames, playback controls, speed selection, timeline scrubbing, a local map, and intensity legends for rain and snow. Its controls and legend areas use the same page-level dark surface as the rest of the dashboard.

### Favorites

![San Francisco favorites view](docs/images/san-francisco-favorites.png)

The Favorites tab lists saved locations in full-width rows, with location selection and red Delete controls.

### Sources

![Sources configuration panel](docs/images/sources-tab.png)

The Sources tab enables or disables providers, changes primary/fallback order, accepts provider keys without displaying their values, tests each API, and saves the configuration for reuse after container restarts.

## Features

- 10-day forecast cards with WU-style weather icons, temperatures, conditions, precipitation, sunrise, and sunset.
- Temperature, moisture/cloud cover, precipitation probability, precipitation total, wind speed, and tide-height charts with data-aware axes and unit-sensitive tick precision.
- Precipitation curves use monotone smoothing for a cleaner visual presentation while tooltips retain the original hourly values.
- Shared crosshair and synchronized tooltips across charts, with collision-aware value badges.
- Day/night shading aligned across the forecast and chart areas.
- Moon phase cards with dates, phase icons, moonrise, and moonset.
- Tide chart and tide events only when the marine response contains usable data; inland locations hide the tide chart. Tide height is shown as a blue line without area fill.
- Forecast, Radar, Favorites, and Sources tabs with an interactive radar map, local location management, and configurable forecast providers.
- Sources configuration with provider enablement, priority ordering, API-key entry and masking, official key links, per-provider testing, and Save controls.
- If the preferred provider returns fewer than the requested 10 forecast days, the next enabled provider is tried automatically; the home screen identifies the coverage-based failover. If no provider can provide 10 days, the longest available forecast is used with an explicit coverage notice.
- The active forecast provider is attributed above the tabs with a link to its source; fallback and stale-data states are labeled when applicable, with clear spacing from the tab controls.
- The header provides a `Refresh every` interval and displays the active provider attribution with the forecast’s local `Last updated` timestamp.
- Radar playback with Play/Pause, 0.5×/1×/2×/4× speed, timeline scrubbing, and smooth frame crossfades.
- URL-persistent locations using Open-Meteo/GeoNames-style numeric IDs, for example `/?id=4947597`.
- Favorite locations stored locally in the browser, with a grey/gold star toggle beside the current location and a selectable/deletable Favorites tab.
- Automatic refresh choices: 30 minutes, 1 hour, 2 hours, 4 hours, 6 hours, or 12 hours. The selected interval is an age threshold for forecast data, not a timer that blindly contacts a provider.

## Quick start

Requirements: Docker Desktop with Compose.

```sh
docker compose up -d --build
```

Open [http://localhost:8787](http://localhost:8787).

Stop the service with:

```sh
docker compose down
```

The default location is Plymouth Municipal Airport, configured in `docker-compose.yml`. Source settings are stored in the named `weather-dashboard-data` Docker volume; normal container rebuilds and restarts preserve them. Do not use `docker compose down -v` unless you intend to delete the saved source settings and keys.

## Choose a location

Use the search box in the page, or open a location directly by numeric ID:

```text
http://localhost:8787/?id=4947597
```

The selected location is also stored in browser local storage. A new search updates the address bar so the location can be bookmarked or shared locally.

## Manage favorite locations

Click the star beside the current location name to add or remove that location from Favorites. Favorites are saved only in the current browser profile, so they require no server-side account or database. Open the Favorites tab to select a saved location or delete it; selecting a favorite also updates the URL to its numeric location ID.

## Data sources

- Forecast and astronomy: configurable Open-Meteo, WeatherAPI.com, NOAA/NWS, and Pirate Weather providers. The Sources tab controls enablement, API keys, and priority order; the first enabled source is primary and the rest are fallbacks.
- Modeled marine sea level/tides: [Open-Meteo Marine Weather API](https://open-meteo.com/en/docs/marine-weather-api). Values are approximate and not for navigation.
- Radar frames: [RainViewer Weather Maps API](https://www.rainviewer.com/api/weather-maps-api.html). The free public API is used for personal use and is attributed in the UI.
- Base map: OpenStreetMap tiles with visible attribution.
- Map controls: Leaflet 1.9.4, loaded from the official CDN reference with Subresource Integrity.

## Configuration

Edit the environment values in `docker-compose.yml` to change the startup default. Put the optional WeatherAPI key in the ignored root `.env` file; do not commit it:

| Variable | Purpose |
| --- | --- |
| `WEATHER_LAT` | Default latitude |
| `WEATHER_LON` | Default longitude |
| `WEATHER_NAME` | Default display name |
| `WEATHER_TZ` | IANA timezone, such as `America/New_York` |
| `WEATHERAPI_KEY` | Optional server-side WeatherAPI.com fallback key |
| `PIRATEWEATHER_KEY` | Optional server-side Pirate Weather key |

The server caches forecast and marine responses for 15 minutes per location; browser assets and API responses are served with no-cache headers so local UI changes appear after refresh. The header provides the `Refresh every` interval and places the active provider attribution with the forecast’s local `Last updated` timestamp. A provider forecast request is made only when the selected location has no cached forecast, source settings have been saved since the last forecast request, or the forecast is older than the selected Refresh interval. Returning focus to the browser tab leaves the forecast display unchanged. Selecting Forecast inside the dashboard can redraw the current presentation. Scheduled refreshes use the same age check. Source settings changed in the Sources tab are persisted in the local Docker data volume and are not written to the repository. API keys are stored only in that local volume, are never returned to the browser, and can be initially seeded through environment variables. If every enabled source fails, the last successful cached forecast is served with a stale-data notice. WeatherAPI.com is requested for ten days, subject to the account plan’s limit, while NOAA/NWS provides up to seven days in the United States. A response with fewer than ten daily entries is treated as insufficient coverage: the next enabled provider is tried, and the home screen identifies the provider that supplied the full ten-day forecast. If no enabled provider supplies ten days, the longest available response is used with an explicit coverage notice.

If the initial forecast request cannot obtain data from any enabled provider and no stale cache exists, the app opens the Sources tab and displays a configuration warning above the provider list. Returning to Forecast after saving source settings triggers a provider request and full forecast/chart rebuild; unsaved edits do not change the active provider configuration.

## Development checks

Run these before committing:

```sh
python3 -m py_compile app.py
python3 -m unittest discover -s tests
docker compose config --quiet
node --check static/app.js
node --check static/tooltips.js
docker compose up -d --build
```

Then verify the page at `http://localhost:8787`, switch locations, open Radar, test playback, and confirm that inland locations hide Tide height.

## Project layout

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the request flow and front-end responsibilities, and [`docs/OPERATIONS.md`](docs/OPERATIONS.md) for deployment and troubleshooting.

## Existing installations

Keep the existing mount at `/data` when upgrading. Switching from a bind mount to the default named volume starts a separate settings store. Back up the original directory before changing mounts. Source settings can contain provider keys. Restrict access to the dashboard and its storage to trusted users. Never commit settings files or credentials.

## Version and license

Version **1.0.0** is the project baseline. See the [changelog](CHANGELOG.md) and [Personal Use License](LICENSE.md). Weather feeds, maps, radar imagery and other third-party resources retain their own terms.

## Container automation

See the [container publication guide](docs/OPERATIONS.md#container-publication) for validation, SHA-tagged builds and digest promotion. The image includes the personal-use license. Existing local Compose installations continue to build from source.
