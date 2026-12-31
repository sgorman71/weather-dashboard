# Weather Dashboard changelog

## Unreleased

## 1.0.0 (pending release)

- Try enabled providers in order until one supplies at least ten forecast days. If all usable forecasts are shorter, show the longest one and explain the choice.
- Keep the last cached forecast available during provider outages.
- Store settings in a named Docker volume for portable installations. Existing bind mounts require the original deployment configuration.
- Add automated checks for provider selection, Docker startup and configuration.
