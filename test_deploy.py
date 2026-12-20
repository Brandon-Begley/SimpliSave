import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import deploy_tailnet as deploy


class InstallTests(unittest.TestCase):
    def test_existing_routes_and_funnel_are_protected(self):
        for config in [
            {"Web": {"server.test.ts.net:8444": {}}},
            {"TCP": {"8444": {"HTTPS": True}}},
            {"AllowFunnel": {"server.test.ts.net:8444": True}},
            {"Foreground": {"session": {"TCP": {"8444": {}}}}},
        ]:
            with self.assertRaises(ValueError):
                deploy.check_config(config, 8444)
        deploy.check_config({"TCP": {"443": {"HTTPS": True}}}, 8444)

    def test_private_target_verification(self):
        cfg = {"TCP": {"8444": {"HTTPS": True}},
               "Web": {"server.test.ts.net:8444": {"Handlers": {
                   "/": {"Proxy": "http://127.0.0.1:8080"}}}}}
        deploy.check_config(cfg, 8444, active=True)
        cfg["AllowFunnel"] = {"server.test.ts.net:8444": True}
        with self.assertRaises(ValueError):
            deploy.check_config(cfg, 8444, active=True)

    def test_login(self):
        self.assertEqual(deploy.check_login("Owner@Example.Com"), "owner@example.com")
        for value in ["", "admin", "a@b.net\nTZ=Other", "$(command)@example.com"]:
            with self.assertRaises(ValueError):
                deploy.check_login(value)

    def test_first_install_sequence(self):
        old_mask = os.umask(0o077)
        self.addCleanup(os.umask, old_mask)
        with tempfile.TemporaryDirectory() as directory:
            original = Path.cwd()
            try:
                os.chdir(directory)
                Path(".env.example").write_text("INITIAL_LOGIN=replace-with-your-tailnet-login\n")
                calls = []

                def run(*args, output=False):
                    calls.append(args)
                    if args[1:3] == ("status", "--json"):
                        return '{"BackendState":"Running","Self":{"DNSName":"node.test.ts.net."}}'
                    if args[1:3] == ("serve", "status"):
                        if any("--bg" in c for c in calls):
                            return '{"TCP":{"8444":{"HTTPS":true}},"Web":{"node.test.ts.net:8444":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}}}}'
                        return '{"TCP":{"443":{"HTTPS":true}}}'
                    return ""

                with patch.object(deploy, "__file__", str(Path.cwd() / "deploy_tailnet.py")), \
                     patch.object(deploy.os, "geteuid", return_value=0, create=True), \
                     patch.object(deploy, "run", side_effect=run), \
                     patch.object(deploy, "check_local") as health, \
                     patch.object(deploy.socket, "socket"), patch("builtins.print"), \
                     patch("builtins.input", side_effect=["owner@example.com", "y"]):
                    deploy.install(8444)
                health.assert_called_once_with("owner@example.com")
                self.assertIn(("tailscale","serve","--bg","--https=8444","http://127.0.0.1:8080"),calls)
                self.assertFalse(any("reset" in c or "funnel" in c for c in calls))
                self.assertEqual(Path(".serve-host").read_text().strip(), "node.test.ts.net")
            finally:
                os.chdir(original)
