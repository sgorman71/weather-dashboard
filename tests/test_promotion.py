import unittest
from unittest.mock import patch
import base64
import urllib.error

from scripts import promote as p

OLD, NEW, LAST = ("a" * 40, "b" * 40, "c" * 40)
D1, D2 = ("sha256:" + digit * 64 for digit in "12")
ORDER = {OLD: 0, NEW: 1, LAST: 2}
MANIFEST = f"""# Last promoted commit: {OLD}
services:
  weather:
    image: {p.PACKAGE}@{D1}
    volumes:
      - fixture:/data
"""


class PromotionTests(unittest.TestCase):
    def test_narrow_change(self):
        self.assertEqual(p.updated(MANIFEST, NEW, D2, ORDER),
                         MANIFEST.replace(OLD, NEW).replace(D1, D2))

    def test_duplicate_and_rollback(self):
        rolled_back = MANIFEST.replace(OLD, LAST)
        for revision in (NEW, LAST):
            self.assertIsNone(p.updated(rolled_back, revision, D2, ORDER))

    def test_malformed_and_unknown(self):
        for text in ("", MANIFEST * 2, MANIFEST.replace(OLD, "d"*40),
                     MANIFEST.replace(p.PACKAGE, "untrusted")):
            with self.assertRaises(ValueError):
                p.updated(text, NEW, D2, ORDER)
        with self.assertRaises(ValueError):
            p.updated(MANIFEST, NEW, "latest", ORDER)

    @patch.object(p, "request")
    @patch.object(p, "validate")
    def test_race_rechecks_current_revision(self, validate, request):
        def snapshot(rev):
            return {"sha": rev, "content": base64.b64encode(MANIFEST.replace(OLD, rev).encode())}
        request.side_effect = [snapshot(OLD), urllib.error.HTTPError("", 409, "", {}, None), snapshot(LAST)]
        p.promote("pilot", NEW, D2, ORDER)
        self.assertEqual(request.call_count, 3)
        validate.assert_called_once()

    @patch.object(p, "request")
    @patch.object(p, "validate", side_effect=ValueError)
    def test_invalid_compose_cannot_publish(self, validate, request):
        request.return_value = {"sha": OLD, "content": base64.b64encode(MANIFEST.encode())}
        with self.assertRaises(ValueError):
            p.promote("pilot", NEW, D2, ORDER)
        request.assert_called_once()


class CommitTests(unittest.TestCase):
    def test_batch(self):
        from scripts.commits import candidates
        with patch("scripts.commits.git", side_effect=[[LAST, OLD], [LAST], [NEW, LAST]]):
            self.assertEqual(candidates(OLD, LAST), [
                {"sha": NEW, "promote": False}, {"sha": LAST, "promote": True}])

    def test_missing_base(self):
        from scripts.commits import candidates
        with patch("scripts.commits.git", return_value=[LAST]):
            with self.assertRaises(ValueError):
                candidates(OLD, LAST)
