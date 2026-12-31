import os
import unittest
from unittest.mock import Mock, patch

with patch.dict(os.environ, {"WEATHER_SETTINGS_PATH": "/dev/null/unconfigured",
                             "WEATHERAPI_KEY": "", "PIRATEWEATHER_KEY": ""}):
    import app


class ForecastTests(unittest.TestCase):
    def setUp(self):
        self.providers = {item["id"]: Mock(side_effect=TimeoutError("private detail"))
                          for item in app.SOURCE_DEFINITIONS}
        self.order = list(self.providers)
        self.settings = {key: {"enabled": True, "key": ""} for key in self.order}
        mocks = patch.multiple(app, cache={}, SOURCE_FETCHERS=self.providers,
                               source_order=self.order, source_settings=self.settings)
        mocks.start()
        self.addCleanup(mocks.stop)

    def offer(self, index, days):
        provider = self.providers[self.order[index]]
        provider.side_effect = None
        provider.return_value = {"daily": {"time": list(range(days))}}
        return provider

    def test_complete_primary_and_cache(self):
        first = self.offer(0, 10)
        result = app.fetch_forecast()
        self.assertNotIn("coverage_fallback", result)
        self.assertIs(result, app.fetch_forecast())
        first.assert_called_once()
        self.providers[self.order[1]].assert_not_called()

    def test_skip_disabled_and_use_full_forecast(self):
        self.offer(0, 7)
        self.settings[self.order[1]]["enabled"] = False
        self.offer(2, 11)
        choice = app.fetch_forecast()["coverage_fallback"]
        self.assertEqual((choice["rejected_days"], choice["selected_days"]), (7, 11))
        self.providers[self.order[1]].assert_not_called()

    def test_best_partial_keeps_first_tie(self):
        self.offer(0, 3)
        best = self.offer(1, 7)
        self.offer(2, 7)
        self.assertIs(app.fetch_forecast(), best.return_value)

    def test_empty_and_failed_sources(self):
        self.offer(0, 0)
        with self.assertRaises(RuntimeError) as error:
            app.fetch_forecast()
        self.assertNotIn("private detail", str(error.exception))

    def test_outage_uses_stale_copy(self):
        first = self.offer(0, 10)
        fresh = app.fetch_forecast()
        first.side_effect = TimeoutError()
        self.assertTrue(app.fetch_forecast(force=True)["stale"])
        self.assertNotIn("stale", fresh)
