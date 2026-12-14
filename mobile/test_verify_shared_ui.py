"""Exercise the deployed-site check against a disposable local HTTP server."""
import contextlib
import importlib.util
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest


spec = importlib.util.spec_from_file_location("verify_shared_ui", Path(__file__).with_name("verify-shared-ui.py"))
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class DeployedReleaseTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.public = Path(temporary.name)
        (self.public / "assets").mkdir()
        (self.public / "index.html").write_bytes(b"synthetic release shell")
        (self.public / "assets" / "main+.js").write_bytes(b"synthetic release code")
        self.files = {"index.html", "assets/main+.js"}
        self.site = {
            "/": self.public.joinpath("index.html").read_bytes(),
            "/?action=delete-account": self.public.joinpath("index.html").read_bytes(),
            "/assets/main%2B.js": self.public.joinpath("assets/main+.js").read_bytes(),
        }
        self.requested = []
        self.types = {"/assets/main%2B.js": "text/javascript"}
        site, types, requested = self.site, self.types, self.requested

        class Server(BaseHTTPRequestHandler):
            def do_GET(self):
                requested.append(self.path)
                entry = site.get(self.path)
                if isinstance(entry, str):
                    self.send_response(302)
                    self.send_header("Location", entry)
                else:
                    self.send_response(200 if entry is not None else 404)
                    self.send_header("Content-Type", types.get(self.path, "text/html; charset=utf-8"))
                self.end_headers()
                if isinstance(entry, bytes):
                    self.wfile.write(entry)

            def log_message(self, *_args):
                pass

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Server)
        thread = Thread(target=httpd.serve_forever, daemon=True)
        thread.start()

        def shutdown():
            httpd.shutdown()
            httpd.server_close()
            thread.join()

        self.addCleanup(shutdown)
        # The package parser requires a TLS origin; this isolated fixture
        # exercises comparison behavior independently of certificate validation.
        self.origin = f"http://127.0.0.1:{httpd.server_port}"

    def test_matches_both_entries_and_the_packaged_bytes(self):
        with contextlib.redirect_stdout(StringIO()):
            checker.verify_deployed(self.origin, self.public, self.files)
        self.assertEqual(self.requested, ["/", "/?action=delete-account", "/assets/main%2B.js"])

    def test_fails_when_live_site_falls_back_to_html_for_a_script(self):
        self.site["/assets/main%2B.js"] = self.site["/"]
        with self.assertRaisesRegex(ValueError, "main%2B.js: deployed bytes differ"):
            checker.verify_deployed(self.origin, self.public, self.files)

    def test_fails_when_javascript_would_be_rejected_by_the_browser(self):
        self.types["/assets/main%2B.js"] = "text/html"
        with self.assertRaisesRegex(ValueError, "main%2B.js: wrong Content-Type"):
            checker.verify_deployed(self.origin, self.public, self.files)

    def test_requires_direct_browser_entry_for_account_deletion(self):
        self.site["/?action=delete-account"] = "/unrelated"
        with self.assertRaisesRegex(ValueError, "delete-account: HTTP 302"):
            checker.verify_deployed(self.origin, self.public, self.files)
        self.assertEqual(self.requested, ["/", "/?action=delete-account"])
