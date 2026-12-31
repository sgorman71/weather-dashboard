import json
import os
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from zoneinfo import ZoneInfo

ROOT = Path(__file__).parent
STATIC = ROOT / "static"
CACHE_SECONDS = 15 * 60
cache = {}
marine_cache = {}
SOURCE_DEFINITIONS = [
    {"id": "open-meteo", "name": "Open-Meteo", "description": "Global forecast with up to ten days.", "requires_key": False},
    {"id": "weatherapi", "name": "WeatherAPI.com", "description": "Ten-day forecast when supported by the account plan.", "requires_key": True, "key_name": "WEATHERAPI_KEY", "key_url": "https://www.weatherapi.com/signup"},
    {"id": "nws", "name": "NOAA/NWS", "description": "Free U.S. government hourly forecast, up to seven days.", "requires_key": False},
    {"id": "pirate-weather", "name": "Pirate Weather", "description": "Dark Sky-compatible forecast service.", "requires_key": True, "key_name": "PIRATEWEATHER_KEY", "key_url": "https://pirateweather.net/"},
]
source_settings = {
    item["id"]: {
        "enabled": item["id"] in {"open-meteo", "weatherapi"},
        "key": os.getenv(item.get("key_name", ""), "").strip() if item.get("key_name") else "",
    }
    for item in SOURCE_DEFINITIONS
}
source_order = [item["id"] for item in SOURCE_DEFINITIONS]
SETTINGS_PATH = Path(os.getenv("WEATHER_SETTINGS_PATH", "/data/source-settings.json"))


def persist_source_settings():
    payload = {
        "sources": {
            source: {"enabled": values["enabled"], "key": values["key"]}
            for source, values in source_settings.items()
        },
        "order": source_order,
    }
    SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary = SETTINGS_PATH.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload), encoding="utf-8")
    os.chmod(temporary, 0o600)
    os.replace(temporary, SETTINGS_PATH)


def load_source_settings():
    if not SETTINGS_PATH.exists():
        return
    try:
        payload = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
        saved_sources = payload.get("sources", {})
        for source, values in saved_sources.items():
            if source not in source_settings or not isinstance(values, dict):
                continue
            if "enabled" in values:
                source_settings[source]["enabled"] = bool(values["enabled"])
            if "key" in values:
                source_settings[source]["key"] = str(values["key"] or "").strip()
        saved_order = payload.get("order", [])
        known = {item["id"] for item in SOURCE_DEFINITIONS}
        if isinstance(saved_order, list) and set(saved_order) == known and len(saved_order) == len(known):
            source_order[:] = saved_order
    except (OSError, ValueError, TypeError):
        # A damaged settings file must not prevent the dashboard from starting;
        # environment-seeded defaults remain usable.
        return


load_source_settings()


def default_location():
    return {
        "latitude": os.getenv("WEATHER_LAT", "41.952"),
        "longitude": os.getenv("WEATHER_LON", "-70.654"),
        "timezone": os.getenv("WEATHER_TZ", "America/New_York"),
        "name": os.getenv("WEATHER_NAME", "Plymouth Municipal Airport"),
    }


def location_cache_key(location):
    return (location["latitude"], location["longitude"], location["timezone"])


def open_meteo_params(location):
    return {
        "latitude": location["latitude"],
        "longitude": location["longitude"],
        "timezone": location["timezone"],
        "forecast_days": "10",
        "temperature_unit": "fahrenheit",
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "hourly": ",".join([
            "temperature_2m", "apparent_temperature", "dew_point_2m",
            "relative_humidity_2m", "precipitation_probability", "precipitation", "rain",
            "snowfall", "cloud_cover", "pressure_msl", "wind_speed_10m",
            "wind_direction_10m", "weather_code",
        ]),
        "daily": ",".join([
            "temperature_2m_max", "temperature_2m_min", "apparent_temperature_max",
            "apparent_temperature_min", "precipitation_sum", "snowfall_sum",
            "weather_code", "sunrise", "sunset", "moonrise", "moonset", "moon_phase",
        ]),
    }


def fetch_open_meteo(location, now):
    request = Request(
        "https://api.open-meteo.com/v1/forecast?" + urlencode(open_meteo_params(location)),
        headers={"User-Agent": "Local Weather Dashboard/1.0"},
    )
    with urlopen(request, timeout=20) as response:
        payload = json.load(response)
    payload["location_name"] = location["name"]
    payload["source"] = "Open-Meteo"
    payload["fetched_at"] = int(now)
    payload["stale"] = False
    payload["fallback"] = False
    apply_current_day_condition(payload["daily"], payload["hourly"], location["timezone"], now)
    return payload


def weatherapi_code_to_wmo(code):
    code = int(code or 0)
    if code == 1000:
        return 0
    if code == 1003:
        return 2
    if code in (1006, 1009):
        return 3
    if code in (1030, 1135, 1147):
        return 45
    if code in (1066, 1114, 1117, 1210, 1213, 1216, 1219, 1222, 1225, 1255, 1258, 1261, 1264):
        return 71 if code in (1066, 1210, 1255) else 75
    if code in (1072, 1168, 1171, 1198, 1201, 1204, 1207, 1249, 1252):
        return 66 if code in (1072, 1168, 1171, 1204, 1207) else 80
    if code in (1087, 1273, 1276, 1279, 1282):
        return 95
    if code in (1150, 1153):
        return 51
    if code in (1063, 1180, 1183, 1186, 1189, 1192, 1195, 1240, 1243, 1246):
        return 61 if code in (1063, 1180, 1183) else 65
    if code in (1186, 1240):
        return 80
    return 3


def local_timestamp(date_text, time_text, time_zone):
    if not time_text or any(marker in str(time_text).lower() for marker in ("no ", "does not ", "not ")):
        return None
    format_string = "%Y-%m-%d %I:%M %p" if any(marker in str(time_text).upper() for marker in ("AM", "PM")) else "%Y-%m-%d %H:%M"
    parsed = datetime.strptime(f"{date_text} {time_text}", format_string)
    return parsed.replace(tzinfo=ZoneInfo(time_zone)).isoformat()


def apply_current_day_condition(daily, hourly, timezone, now):
    """Use the nearest local hourly condition for today's forecast card."""
    today = datetime.fromtimestamp(now, ZoneInfo(timezone)).date().isoformat()
    try:
        daily_index = daily.get("time", []).index(today)
    except ValueError:
        return

    current = datetime.fromtimestamp(now, ZoneInfo(timezone))
    candidates = []
    for index, value in enumerate(hourly.get("time", [])):
        if value is None:
            continue
        try:
            timestamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=ZoneInfo(timezone))
            if timestamp.astimezone(ZoneInfo(timezone)).date().isoformat() == today:
                code = hourly.get("weather_code", [])[index]
                if code is not None:
                    candidates.append((abs(timestamp - current), code))
        except (IndexError, TypeError, ValueError):
            continue
    if candidates:
        daily["weather_code"][daily_index] = min(candidates, key=lambda item: item[0])[1]


def moon_phase_value(value):
    phases = {
        "new moon": 0.0, "waxing crescent": 0.125, "first quarter": 0.25,
        "waxing gibbous": 0.375, "full moon": 0.5, "waning gibbous": 0.625,
        "last quarter": 0.75, "waning crescent": 0.875,
    }
    return phases.get(str(value or "").lower())


def normalize_weatherapi(payload, location, now):
    forecast_days = payload.get("forecast", {}).get("forecastday", [])
    hourly_days = [hour for day in forecast_days for hour in day.get("hour", [])]
    timezone = location["timezone"]
    hourly = {
        "time": [local_timestamp(item.get("time", "").replace(" ", "T").split("T")[0], item.get("time", "").split(" ", 1)[-1], timezone) for item in hourly_days],
        "temperature_2m": [item.get("temp_f") for item in hourly_days],
        "apparent_temperature": [item.get("feelslike_f") for item in hourly_days],
        "dew_point_2m": [item.get("dewpoint_f") for item in hourly_days],
        "relative_humidity_2m": [item.get("humidity") for item in hourly_days],
        "precipitation_probability": [item.get("chance_of_rain") for item in hourly_days],
        "precipitation": [item.get("precip_in") for item in hourly_days],
        "rain": [item.get("precip_in") if item.get("will_it_rain") else 0 for item in hourly_days],
        "snowfall": [float(item.get("snow_cm") or 0) * 0.3937008 for item in hourly_days],
        "cloud_cover": [item.get("cloud") for item in hourly_days],
        "pressure_msl": [float(item.get("pressure_in") or 0) * 33.8639 for item in hourly_days],
        "wind_speed_10m": [item.get("wind_mph") for item in hourly_days],
        "wind_direction_10m": [item.get("wind_degree") for item in hourly_days],
        "weather_code": [weatherapi_code_to_wmo(item.get("condition", {}).get("code")) for item in hourly_days],
    }
    daily = {key: [] for key in (
        "time", "temperature_2m_max", "temperature_2m_min", "apparent_temperature_max",
        "apparent_temperature_min", "precipitation_sum", "snowfall_sum", "weather_code",
        "sunrise", "sunset", "moonrise", "moonset", "moon_phase",
    )}
    for day in forecast_days:
        date_text = day.get("date")
        values = day.get("day", {})
        astro = day.get("astro", {})
        daily["time"].append(date_text)
        daily["temperature_2m_max"].append(values.get("maxtemp_f"))
        daily["temperature_2m_min"].append(values.get("mintemp_f"))
        daily["apparent_temperature_max"].append(values.get("maxtemp_f"))
        daily["apparent_temperature_min"].append(values.get("mintemp_f"))
        daily["precipitation_sum"].append(values.get("totalprecip_in") or 0)
        daily["snowfall_sum"].append(float(values.get("totalsnow_cm") or 0) * 0.3937008)
        daily["weather_code"].append(weatherapi_code_to_wmo(values.get("condition", {}).get("code")))
        daily["sunrise"].append(local_timestamp(date_text, astro.get("sunrise"), timezone))
        daily["sunset"].append(local_timestamp(date_text, astro.get("sunset"), timezone))
        daily["moonrise"].append(local_timestamp(date_text, astro.get("moonrise"), timezone))
        daily["moonset"].append(local_timestamp(date_text, astro.get("moonset"), timezone))
        daily["moon_phase"].append(moon_phase_value(astro.get("moon_phase")))
    apply_current_day_condition(daily, hourly, timezone, now)
    return {
        "latitude": location["latitude"], "longitude": location["longitude"], "timezone": timezone,
        "location_name": location["name"], "source": "WeatherAPI.com",
        "fetched_at": int(now), "stale": False, "fallback": True,
        "coverage_note": "WeatherAPI.com: up to 10 days requested",
        "hourly": hourly, "daily": daily,
    }


def fetch_weatherapi(location, now):
    key = source_settings["weatherapi"]["key"]
    if not key or key == "replace_with_your_weatherapi_key":
        raise RuntimeError("WeatherAPI fallback is not configured.")
    params = {"key": key, "q": f"{location['latitude']},{location['longitude']}", "days": "10", "aqi": "no", "alerts": "no"}
    request = Request(
        "https://api.weatherapi.com/v1/forecast.json?" + urlencode(params),
        headers={"User-Agent": "Local Weather Dashboard/1.0"},
    )
    with urlopen(request, timeout=20) as response:
        payload = json.load(response)
    return normalize_weatherapi(payload, location, now)


def nws_code(text):
    value = str(text or "").lower()
    if "thunder" in value: return 95
    if "snow" in value or "blizzard" in value: return 73
    if "sleet" in value or "freezing rain" in value: return 66
    if "rain" in value or "shower" in value: return 63
    if "fog" in value: return 45
    if "overcast" in value: return 3
    if "cloud" in value: return 2
    return 0


def fetch_nws(location, now):
    point_request = Request(
        f"https://api.weather.gov/points/{location['latitude']},{location['longitude']}",
        headers={"User-Agent": "Local Weather Dashboard/1.0"},
    )
    with urlopen(point_request, timeout=15) as response:
        point = json.load(response)
    hourly_url = point.get("properties", {}).get("forecastHourly")
    if not hourly_url:
        raise RuntimeError("NWS did not return an hourly forecast endpoint.")
    with urlopen(Request(hourly_url, headers={"User-Agent": "Local Weather Dashboard/1.0"}), timeout=15) as response:
        payload = json.load(response)
    periods = payload.get("properties", {}).get("periods", [])
    if not periods:
        raise RuntimeError("NWS returned no hourly forecast periods.")
    timezone = location["timezone"]
    hourly = {key: [] for key in ("time", "temperature_2m", "apparent_temperature", "dew_point_2m", "relative_humidity_2m", "precipitation_probability", "precipitation", "rain", "snowfall", "cloud_cover", "pressure_msl", "wind_speed_10m", "wind_direction_10m", "weather_code")}
    grouped = {}
    for period in periods:
        start = period.get("startTime")
        if not start: continue
        timestamp = datetime.fromisoformat(start.replace("Z", "+00:00"))
        day = timestamp.astimezone(ZoneInfo(timezone)).date().isoformat()
        temp = period.get("temperature")
        humidity = (period.get("relativeHumidity") or {}).get("value")
        precip = (period.get("probabilityOfPrecipitation") or {}).get("value")
        wind = str(period.get("windSpeed") or "").split()[0]
        try: wind = float(wind)
        except ValueError: wind = None
        direction = str(period.get("windDirection") or "")
        direction_degrees = {"N": 0, "NE": 45, "E": 90, "SE": 135, "S": 180, "SW": 225, "W": 270, "NW": 315}.get(direction)
        values = [start, temp, temp, None, humidity, precip, 0, 0, None, None, wind, direction_degrees, nws_code(period.get("shortForecast"))]
        for key, value in zip(("time", "temperature_2m", "apparent_temperature", "dew_point_2m", "relative_humidity_2m", "precipitation_probability", "precipitation", "rain", "snowfall", "cloud_cover", "wind_speed_10m", "wind_direction_10m", "weather_code"), values):
            hourly[key].append(value)
        grouped.setdefault(day, []).append((period, temp, precip))
    daily = {key: [] for key in ("time", "temperature_2m_max", "temperature_2m_min", "apparent_temperature_max", "apparent_temperature_min", "precipitation_sum", "snowfall_sum", "weather_code", "sunrise", "sunset", "moonrise", "moonset", "moon_phase")}
    for day, items in grouped.items():
        temperatures = [item[1] for item in items if isinstance(item[1], (int, float))]
        daily["time"].append(day)
        daily["temperature_2m_max"].append(max(temperatures) if temperatures else None)
        daily["temperature_2m_min"].append(min(temperatures) if temperatures else None)
        daily["apparent_temperature_max"].append(max(temperatures) if temperatures else None)
        daily["apparent_temperature_min"].append(min(temperatures) if temperatures else None)
        daily["precipitation_sum"].append(0)
        daily["snowfall_sum"].append(0)
        daily["weather_code"].append(nws_code(items[len(items) // 2][0].get("shortForecast")))
        for key in ("sunrise", "sunset", "moonrise", "moonset", "moon_phase"): daily[key].append(None)
    apply_current_day_condition(daily, hourly, timezone, now)
    return {"latitude": location["latitude"], "longitude": location["longitude"], "timezone": timezone, "location_name": location["name"], "source": "NOAA/NWS", "fetched_at": int(now), "stale": False, "fallback": True, "coverage_note": "NOAA/NWS hourly forecast: up to 7 days", "hourly": hourly, "daily": daily}


def fetch_pirate_weather(location, now):
    key = source_settings["pirate-weather"]["key"]
    if not key: raise RuntimeError("Pirate Weather requires an API key.")
    request = Request(f"https://api.pirateweather.net/forecast/{key}/{location['latitude']},{location['longitude']}?units=us&extend=hourly", headers={"User-Agent": "Local Weather Dashboard/1.0"})
    with urlopen(request, timeout=20) as response: payload = json.load(response)
    hourly_data = payload.get("hourly", {}).get("data", [])
    daily_data = payload.get("daily", {}).get("data", [])
    hourly = {key: [] for key in ("time", "temperature_2m", "apparent_temperature", "dew_point_2m", "relative_humidity_2m", "precipitation_probability", "precipitation", "rain", "snowfall", "cloud_cover", "pressure_msl", "wind_speed_10m", "wind_direction_10m", "weather_code")}
    for item in hourly_data:
        hourly["time"].append(datetime.fromtimestamp(item.get("time", 0), ZoneInfo(location["timezone"])).isoformat())
        hourly["temperature_2m"].append(item.get("temperature")); hourly["apparent_temperature"].append(item.get("apparentTemperature")); hourly["dew_point_2m"].append(item.get("dewPoint")); hourly["relative_humidity_2m"].append((item.get("humidity") or 0) * 100); hourly["precipitation_probability"].append((item.get("precipProbability") or 0) * 100); hourly["precipitation"].append(item.get("precipAccumulation") or 0); hourly["rain"].append(item.get("precipType") == "rain" and (item.get("precipIntensity") or 0) or 0); hourly["snowfall"].append(item.get("precipType") == "snow" and (item.get("precipIntensity") or 0) or 0); hourly["cloud_cover"].append((item.get("cloudCover") or 0) * 100); hourly["pressure_msl"].append(item.get("pressure")); hourly["wind_speed_10m"].append(item.get("windSpeed")); hourly["wind_direction_10m"].append(item.get("windBearing")); hourly["weather_code"].append(nws_code(item.get("summary")))
    daily = {key: [] for key in ("time", "temperature_2m_max", "temperature_2m_min", "apparent_temperature_max", "apparent_temperature_min", "precipitation_sum", "snowfall_sum", "weather_code", "sunrise", "sunset", "moonrise", "moonset", "moon_phase")}
    for item in daily_data:
        daily["time"].append(datetime.fromtimestamp(item.get("time", 0), ZoneInfo(location["timezone"])).date().isoformat()); daily["temperature_2m_max"].append(item.get("temperatureHigh")); daily["temperature_2m_min"].append(item.get("temperatureLow")); daily["apparent_temperature_max"].append(item.get("apparentTemperatureHigh")); daily["apparent_temperature_min"].append(item.get("apparentTemperatureLow")); daily["precipitation_sum"].append(item.get("precipAccumulation") or 0); daily["snowfall_sum"].append(0); daily["weather_code"].append(nws_code(item.get("summary"))); daily["sunrise"].append(datetime.fromtimestamp(item["sunriseTime"], ZoneInfo(location["timezone"])).isoformat() if item.get("sunriseTime") else None); daily["sunset"].append(datetime.fromtimestamp(item["sunsetTime"], ZoneInfo(location["timezone"])).isoformat() if item.get("sunsetTime") else None); daily["moonrise"].append(None); daily["moonset"].append(None); daily["moon_phase"].append(item.get("moonPhase"))
    apply_current_day_condition(daily, hourly, location["timezone"], now)
    return {"latitude": location["latitude"], "longitude": location["longitude"], "timezone": location["timezone"], "location_name": location["name"], "source": "Pirate Weather", "fetched_at": int(now), "stale": False, "fallback": True, "hourly": hourly, "daily": daily}


SOURCE_FETCHERS = {"open-meteo": fetch_open_meteo, "weatherapi": fetch_weatherapi, "nws": fetch_nws, "pirate-weather": fetch_pirate_weather}
REQUIRED_FORECAST_DAYS = 10


def fetch_forecast(location=None, force=False):
    location = location or default_location()
    cache_key = location_cache_key(location)
    now = time.time()
    cached = cache.get(cache_key)
    if cached and not force and now - cached["at"] < CACHE_SECONDS:
        return cached["data"]
    errors = []
    best_short_payload = None
    best_short_provider = None
    best_short_days = 0
    best_short_index = 0
    short_provider = None
    short_provider_days = 0
    providers = [(source, SOURCE_FETCHERS[source]) for source in source_order if source_settings[source]["enabled"]]
    for index, (source, provider) in enumerate(providers):
        provider_name = next(item["name"] for item in SOURCE_DEFINITIONS if item["id"] == source)
        try:
            payload = provider(location, now)
            available_days = len(payload.get("daily", {}).get("time", []))
            if available_days < REQUIRED_FORECAST_DAYS:
                errors.append(f"{provider_name} returned only {available_days} forecast days; {REQUIRED_FORECAST_DAYS} required.")
                if short_provider is None:
                    short_provider = provider_name
                    short_provider_days = available_days
                if available_days > best_short_days:
                    best_short_payload = payload
                    best_short_provider = provider_name
                    best_short_days = available_days
                    best_short_index = index
                continue
            payload["source"] = provider_name + (" fallback" if index else "")
            if short_provider:
                payload["coverage_fallback"] = {
                    "rejected_provider": short_provider,
                    "rejected_days": short_provider_days,
                    "selected_provider": provider_name,
                    "selected_days": available_days,
                    "requested_days": REQUIRED_FORECAST_DAYS,
                }
            cache[cache_key] = {"at": now, "data": payload}
            return payload
        except Exception as exc:
            errors.append(f"{provider_name}: {type(exc).__name__}")
    if best_short_payload:
        best_short_payload["source"] = best_short_provider + (" fallback" if best_short_index else "")
        best_short_payload["coverage_fallback"] = {
            "selected_provider": best_short_provider,
            "selected_days": best_short_days,
            "requested_days": REQUIRED_FORECAST_DAYS,
        }
        cache[cache_key] = {"at": now, "data": best_short_payload}
        return best_short_payload
    if cached:
        payload = dict(cached["data"])
        payload["stale"] = True
        payload["source"] = f"{payload.get('source', 'Weather data')} (stale cache)"
        payload["stale_reason"] = "No enabled provider returned a usable forecast."
        return payload
    raise RuntimeError("Fresh weather unavailable and no cached forecast exists. " + " | ".join(errors))


def fetch_marine(location):
    cache_key = (location["latitude"], location["longitude"], location["timezone"])
    now = time.time()
    cached = marine_cache.get(cache_key)
    if cached and now - cached["at"] < CACHE_SECONDS:
        return cached["data"]

    params = {
        "latitude": location["latitude"],
        "longitude": location["longitude"],
        "timezone": location["timezone"],
        # Include the previous day so today's first tide extremum has a
        # preceding sample for the client-side local-extrema detector.
        "past_days": "1",
        "forecast_days": "10",
        "hourly": "sea_level_height_msl",
    }
    request = Request(
        "https://marine-api.open-meteo.com/v1/marine?" + urlencode(params),
        headers={"User-Agent": "Local Weather Dashboard/1.0"},
    )
    with urlopen(request, timeout=20) as response:
        payload = json.load(response)
    marine_cache[cache_key] = {"at": now, "data": payload}
    return payload


def safe_provider_error(error):
    if getattr(error, "code", None):
        return f"HTTP {error.code}"
    return f"{type(error).__name__}: {error}"


def source_config_payload():
    return {"sources": [{**definition, "enabled": source_settings[definition["id"]]["enabled"], "key_configured": bool(source_settings[definition["id"]]["key"]), "order": source_order.index(definition["id"])} for definition in source_ordered_definitions()]}


def source_ordered_definitions():
    definitions = {item["id"]: item for item in SOURCE_DEFINITIONS}
    return [definitions[source] for source in source_order]


def apply_source_config(payload):
    requested = payload.get("sources") if isinstance(payload, dict) else None
    if not isinstance(requested, list): raise ValueError("Sources must be a list.")
    known = {item["id"] for item in SOURCE_DEFINITIONS}
    ids = [item.get("id") for item in requested if isinstance(item, dict) and item.get("id") in known]
    if set(ids) != known or len(ids) != len(known): raise ValueError("Every supported source must appear exactly once.")
    for item in requested:
        source = item["id"]
        source_settings[source]["enabled"] = bool(item.get("enabled"))
        if "key" in item: source_settings[source]["key"] = str(item.get("key") or "").strip()
    source_order[:] = ids
    persist_source_settings()
    cache.clear()
    return source_config_payload()


def test_source(source, location):
    started = time.perf_counter()
    names = {"open-meteo": "Open-Meteo", "weatherapi": "WeatherAPI.com", "nws": "NOAA/NWS", "pirate-weather": "Pirate Weather"}
    try:
        if source == "open-meteo":
            payload = fetch_open_meteo(location, time.time())
            detail = f"Forecast returned {len(payload.get('daily', {}).get('time', []))} days."
        elif source == "weatherapi":
            payload = fetch_weatherapi(location, time.time())
            detail = f"Forecast returned {len(payload.get('daily', {}).get('time', []))} days."
        elif source == "nws":
            payload = fetch_nws(location, time.time())
            detail = f"Hourly forecast returned {len(payload.get('hourly', {}).get('time', []))} periods across {len(payload.get('daily', {}).get('time', []))} days."
        elif source == "pirate-weather":
            key = source_settings["pirate-weather"]["key"]
            if not key:
                return {"provider": names[source], "status": "not_configured", "detail": "This source requires an API key.", "latency_ms": 0}
            payload = fetch_pirate_weather(location, time.time())
            detail = f"Forecast returned {len(payload.get('daily', {}).get('time', []))} daily entries and {len(payload.get('hourly', {}).get('time', []))} hourly points."
        else:
            raise ValueError("Unknown weather source.")
        return {"provider": names[source], "status": "ok", "detail": detail, "latency_ms": round((time.perf_counter() - started) * 1000)}
    except Exception as error:
        return {"provider": names.get(source, source), "status": "error", "detail": safe_provider_error(error), "latency_ms": round((time.perf_counter() - started) * 1000)}


def geocode(query):
    params = {"name": query, "count": 8, "language": "en", "format": "json"}
    request = Request(
        "https://geocoding-api.open-meteo.com/v1/search?" + urlencode(params),
        headers={"User-Agent": "Local Weather Dashboard/1.0"},
    )
    with urlopen(request, timeout=15) as response:
        payload = json.load(response)
    return [{
        "id": item.get("id"),
        "name": item.get("name"),
        "admin1": item.get("admin1"),
        "country": item.get("country"),
        "latitude": item.get("latitude"),
        "longitude": item.get("longitude"),
        "timezone": item.get("timezone", "GMT"),
    } for item in payload.get("results", [])]


def geocode_id(location_id):
    request = Request(
        "https://geocoding-api.open-meteo.com/v1/get?" + urlencode({"id": location_id}),
        headers={"User-Agent": "Local Weather Dashboard/1.0"},
    )
    with urlopen(request, timeout=15) as response:
        payload = json.load(response)
    item = payload.get("results", [{}])[0] if isinstance(payload.get("results"), list) else payload
    if not item or not item.get("latitude") or not item.get("longitude"):
        raise ValueError("Location ID was not found.")
    return {
        "id": item.get("id"),
        "name": item.get("name"),
        "admin1": item.get("admin1"),
        "country": item.get("country"),
        "latitude": item.get("latitude"),
        "longitude": item.get("longitude"),
        "timezone": item.get("timezone", "GMT"),
    }


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC), **kwargs)

    def end_headers(self):
        # This is a local dashboard; always fetch the current HTML/CSS/JS so
        # visual tweaks and behavior fixes are not hidden by browser caching.
        if not urlparse(self.path).path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        super().end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        if parsed.path == "/api/sources":
            body = json.dumps(source_config_payload()).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        if parsed.path == "/api/geocode":
            try:
                term = query.get("q", [""])[0].strip()
                if len(term) < 2:
                    raise ValueError("Enter at least two characters.")
                body = json.dumps({"results": geocode(term)}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
            except Exception as exc:
                body = json.dumps({"error": str(exc)}).encode()
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            return
        if parsed.path == "/api/location":
            try:
                location_id = query.get("id", [""])[0].strip()
                if not location_id.isdigit():
                    raise ValueError("Location ID must be numeric.")
                body = json.dumps(geocode_id(location_id)).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
            except Exception as exc:
                body = json.dumps({"error": str(exc)}).encode()
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            return
        if parsed.path == "/api/forecast":
            try:
                location = None
                if "lat" in query and "lon" in query:
                    location = {
                        "latitude": query["lat"][0],
                        "longitude": query["lon"][0],
                        "timezone": query.get("tz", ["GMT"])[0],
                        "name": query.get("name", ["Selected location"])[0],
                    }
                force = query.get("force", ["0"])[0].lower() in {"1", "true", "yes"}
                body = json.dumps(fetch_forecast(location, force=force)).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
            except Exception as exc:
                body = json.dumps({"error": str(exc)}).encode()
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            return
        if parsed.path == "/api/marine":
            try:
                if "lat" not in query or "lon" not in query:
                    raise ValueError("Latitude and longitude are required.")
                location = {
                    "latitude": query["lat"][0],
                    "longitude": query["lon"][0],
                    "timezone": query.get("tz", ["GMT"])[0],
                }
                body = json.dumps(fetch_marine(location)).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
            except Exception as exc:
                body = json.dumps({"error": str(exc)}).encode()
                self.send_response(502)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            return
        if parsed.path == "/api/source-test":
            try:
                source = query.get("source", [""])[0].strip()
                if source not in {"open-meteo", "weatherapi", "nws", "pirate-weather"}:
                    raise ValueError("Unknown weather source.")
                base = default_location()
                location = {"latitude": query.get("lat", [base["latitude"]])[0], "longitude": query.get("lon", [base["longitude"]])[0], "timezone": query.get("tz", [base["timezone"]])[0], "name": query.get("name", [base["name"]])[0]}
                body = json.dumps(test_source(source, location)).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
            except Exception as exc:
                body = json.dumps({"error": safe_provider_error(exc)}).encode()
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            return
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path != "/api/sources":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            body = json.dumps(apply_source_config(payload)).encode()
            self.send_response(200)
        except Exception as exc:
            body = json.dumps({"error": safe_provider_error(exc)}).encode()
            self.send_response(400)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", 8787), Handler)
    print("Weather dashboard listening on http://localhost:8787", flush=True)
    server.serve_forever()
