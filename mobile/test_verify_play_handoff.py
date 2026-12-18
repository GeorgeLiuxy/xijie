"""Offline failure cases for the Play handoff. No upload key, account or AAB required."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import verify_play_handoff as handoff


def draft():
    return {"draft": True, "tag_name": handoff.TAG, "assets": [
        {"id": 42, "name": handoff.NAME, "size": handoff.SIZE,
         "state": "uploaded", "digest": "sha256:" + handoff.SHA256}
    ]}


class HandoffTest(unittest.TestCase):
    def test_selects_the_unique_draft(self):
        self.assertEqual(handoff.asset_id([{"tag_name": "other"}, draft()]), 42)
        for releases in ([], [draft(), draft()], [dict(draft(), draft=False)], [dict(draft(), assets=[])]):
            with self.subTest(releases=releases), self.assertRaises(ValueError):
                handoff.asset_id(releases)

    def test_rejects_changed_or_extra_assets(self):
        for key, value in (("name", "test.apk"), ("state", "starter"), ("digest", "sha256:bad"),
                           ("size", 1), ("id", "42/other")):
            release = draft()
            release["assets"][0][key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                handoff.asset_id([release])
        release = draft()
        release["assets"].append(release["assets"][0])
        with self.assertRaises(ValueError):
            handoff.asset_id([release])

    def test_no_overwrite_or_network_when_file_exists(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(handoff, "gh_get") as get:
            path = Path(folder) / handoff.NAME
            path.write_bytes(b"existing")
            with self.assertRaises(ValueError):
                handoff.download(path)
            get.assert_not_called()
            self.assertEqual(path.read_bytes(), b"existing")

    def test_corrupt_response_never_saved(self):
        bad = b"wrong file"
        with tempfile.TemporaryDirectory() as folder, patch.object(handoff, "gh_get") as get, \
                patch.object(handoff, "SIZE", len(bad)):
            path = Path(folder) / handoff.NAME
            get.side_effect = [json.dumps([draft()]).encode(), bad]
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                handoff.download(path)
            get.assert_called_with("releases/assets/42", binary=True)
            self.assertFalse(path.exists())


if __name__ == "__main__":
    unittest.main()
