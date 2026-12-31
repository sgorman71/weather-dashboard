# Operations and redeployment

## Start or redeploy

From the repository root:

```sh
docker compose up -d --build
```

The service listens on port `8787`. To use a different host port, change the left side of the port mapping in `docker-compose.yml`.

Source settings and API keys are stored in the named `weather-dashboard-data` Docker volume. Rebuilding or restarting the service preserves them. Avoid `docker compose down -v`, which removes the volume and its saved source configuration.

## Stop and inspect

```sh
docker compose ps
docker compose logs --tail=100 weather
docker compose down
```

The service is configured with `restart: unless-stopped`.

## Validation checklist

1. Open `http://localhost:8787`.
2. Confirm the default location loads and the page title ends in `Weather`.
3. Search for another location and verify the URL changes to `?id=...`.
4. Switch between Forecast and Radar.
5. In Radar, verify the map initializes when the tab opens, is centered on the selected location, the latest frame loads, the slider works, and Play/Pause and speed changes work. If the radar provider is unavailable, verify that a visible status appears and the base map or last successful frame remains usable.
6. Test an inland location such as San Antonio and confirm Tide height is absent.
7. Return to Plymouth or another coastal location and confirm the tide chart appears.
8. Hover each chart and verify the crosshair and units in the tooltips.
9. Check a location with small precipitation values and confirm adjacent Y-axis labels remain distinct (for example, `0.00`, `0.03`, `0.06`, `0.09`, `0.12`).
10. Check larger precipitation and wind ranges, positive/negative tide values, and temperatures spanning 32°F; verify the scale, units, freezing line, and tooltip positions remain correct.
11. Hover precipitation totals and confirm inch values retain two decimals, including `0.00 in` and `0.10 in`.
12. Hover each graph and confirm the solid medium-grey 2px pointer line tracks the cursor, remains above the plotted data, and passes behind the tooltip badges. If the tooltip appears without a line, rebuild and hard-reload the page because the chart JavaScript is served as a static asset.
13. Confirm the precipitation charts use smooth monotone curves without overshoot, while their tooltips still report the sampled hourly values.
14. Confirm the tide chart, when present, is a blue line without shaded area fill.
15. Click the star beside a location name and confirm it turns gold, appears in Favorites, and remains after refresh. Select a favorite to change location and confirm the URL changes to its numeric ID; use Delete to remove it without changing the current forecast.
16. Confirm the Forecast and moon tables, chart cards/legend gutters, Favorites panel, and Radar controls/legend match the page background; the radar map itself should retain its map surface. Confirm Favorites rows span the table width and Delete buttons are red.
17. Confirm the provider attribution appears above the tabs, links to the active provider, labels fallback/stale states correctly, and has visible spacing before the tab controls.
18. Confirm the header shows `Refresh every`, the active provider attribution, and a local `Last updated` date/time.
19. Put a provider limited to fewer than ten days first in Sources, with a provider capable of ten days enabled after it. Confirm the first provider is skipped, the full-coverage provider is selected, and the home screen displays a coverage notice above the tabs. If no enabled provider can supply ten days, confirm the longest available response is shown with the no-full-coverage notice.
20. Compare the forecast-day and moon-day boundaries with the vertical day lines and day/night shading in every chart; all ten columns should remain aligned from left to right, including when the first hourly sample is later than local midnight.
21. Confirm the Cloud Cover area fill rises from the 0% baseline to the gray line and never forms a diagonal bridge across missing samples.
22. Open Sources and confirm the provider cards remain horizontally aligned when the browser is resized; order controls, provider details, key fields, and Save/Test buttons should remain separated.
23. Verify configured keys appear only as masked dots, unconfigured required keys say `No key configured`, and no API key value is returned in the page or API response.
24. Change a source order, enabled state, or key, save it, return to Forecast, and confirm the forecast cards and all charts regenerate. Confirm that unsaved source edits do not alter the active provider configuration or trigger a provider request.
25. Restart or rebuild the container and confirm the Sources configuration remains present. If no enabled provider can return data on an initial load, confirm the app opens Sources with the source-configuration warning.
26. Click Forecast after visiting each other tab and confirm the cards and every chart redraw without a provider request when the cached forecast is within the selected interval. Confirm that a missing forecast, saved source change, or forecast older than the selected interval requests data. Confirm the scheduled interval uses that same age check. Switch away from the browser tab and back before the timer is due and confirm that the forecast does not redraw or request data.

## Common problems

### Radar appears as scattered or oversized tiles

Leaflet CSS must load before the map initializes. Check the browser network console for the Leaflet stylesheet and confirm the official integrity hash in `static/index.html`. Then reload after rebuilding:

```sh
docker compose up -d --build
```

### Radar does not load or animate

The free RainViewer feed supplies recent past frames only. Check that `https://api.rainviewer.com/public/weather-maps.json` returns a JSON response with `radar.past`. The Radar tab initializes lazily and reports metadata, map-library, and tile failures in its controls. A temporary provider outage should leave the base map or last successful radar frame usable.

### Tide chart appears for an inland location

Check that missing marine values remain `null`/`NaN` in `static/app.js`. Do not use `Number(null)` when checking marine samples; JavaScript converts `null` to zero.

### Browser appears to show old styling

The server sends no-cache headers and the assets use versioned query strings. Rebuild the container and use a hard reload (`Cmd+Shift+R` on macOS). The Sources bundle is cache-busted when its layout changes.

### Y-axis labels repeat or lose useful precision

Chart axes are intentionally data-aware. `chartAxis()` selects a readable tick interval and derives decimal precision from that interval. If labels repeat, inspect the helper and confirm the same returned `min`, `max`, `step`, and `precision` are being used for gridlines, labels, and tooltip mapping. Do not restore a global formatter based only on the chart maximum; small inch values require finer precision than temperature or wind values.

## External-service notes

This dashboard depends on public services at runtime. Configurable forecast providers are Open-Meteo, WeatherAPI.com, NOAA/NWS, and Pirate Weather; Open-Meteo also supplies marine data; RainViewer supplies radar metadata and tiles; OpenStreetMap supplies base tiles; and Leaflet is loaded from a CDN. WeatherAPI.com is requested for ten days when the account plan permits it, NOAA/NWS supplies up to seven days, and Pirate Weather supplies today plus the next seven days in its daily block. Responses shorter than ten days are insufficient for the preferred forecast and trigger the next enabled provider; the UI identifies both full-coverage failover and the no-full-coverage case. These services can change availability or response details, so preserve graceful failure behavior when modifying the integrations.

## Container publication

Pull requests test the dashboard without publishing. On the owner's main branch, the workflow enumerates each new commit, runs the application tests, checks Compose and builds for Linux AMD64. It starts the candidate without external networking, verifies the Docker health check and reads the local sources API. A failed candidate cannot advance the deployment.

Successful main builds use a full commit tag under `ghcr.io/sgorman71/weather-dashboard`. Only first-parent revisions may advance the production environment. Side-branch commits introduced by a merge are tested and built but their unmerged snapshots cannot replace the deployed application. Pushes over 256 commits or with rewritten main history require review.

A separate promotion job uses the repository secret `DEPLOYMENT_TOKEN`. It checks the candidate against the recorded revision, validates the updated private Compose file and commits the digest using a conditional write. A publication or configuration update does not prove the service is running. Verify the live image and stored settings independently. This workflow does not change the public Compose volume or self-hosted installation commands.

For a manual rollback, restore the earlier image digest in the environment manifest and leave the last promoted commit marker unchanged. Review data compatibility first. A newer successful build may supersede the rollback.

### Verify the published image

Inspect the candidate's source revision label and the pulled image's repository digests. Compare the expected registry digest to a repository digest, not to the local image ID. After a replacement, check the health status, homepage and provider order. A successful image pull alone does not confirm that the application is ready.

The managed installation polls the private manifest every ten minutes. The weekly retention workflow lists the latest five builds. It skips deletion because Git polling does not report the running digest to GitHub. Preserve both the running and previous working images when reviewing storage.
