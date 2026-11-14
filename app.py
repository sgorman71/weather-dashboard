import json
import os
import time
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = Path(__file__).parent
STATIC = ROOT / "static"
CACHE_SECONDS = 600
cache = {}
marine_cache = {}


def fetch_forecast(location=None):
    location = location or {
        "latitude": os.getenv("WEATHER_LAT", "41.952"),
        "longitude": os.getenv("WEATHER_LON", "-70.654"),
        "timezone": os.getenv("WEATHER_TZ", "America/New_York"),
        "name": os.getenv("WEATHER_NAME", "Plymouth Municipal Airport"),
    }
    cache_key = (location["latitude"], location["longitude"], location["timezone"])
    now = time.time()
    cached = cache.get(cache_key)
    if cached and now - cached["at"] < CACHE_SECONDS:
        return cached["data"]

    params = {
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
    request = Request(
        "https://api.open-meteo.com/v1/forecast?" + urlencode(params),
        headers={"User-Agent": "Local Weather Dashboard/1.0"},
    )
    with urlopen(request, timeout=20) as response:
        payload = json.load(response)

    payload["location_name"] = location["name"]
    payload["source"] = "Open-Meteo"
    payload["fetched_at"] = int(now)
    cache[cache_key] = {"at": now, "data": payload}
    return payload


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
                body = json.dumps(fetch_forecast(location)).encode()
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
        super().do_GET()


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", 8787), Handler)
    print("Weather dashboard listening on http://localhost:8787", flush=True)
    server.serve_forever()
