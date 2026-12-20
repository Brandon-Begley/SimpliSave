"""Install SimpliSave in a Docker guest with its own userspace Tailscale node."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

from deploy_tailnet import check_config, check_login, run


COMPOSE = ["docker", "compose", "-p", "simplisave", "-f", "compose.guest.yaml"]
TS = [*COMPOSE, "exec", "-T", "tailnet", "tailscale", "--socket=/tmp/ts.sock"]


def validate_stack(config):
    services = config["services"]
    if set(services) != {"budget", "tailnet"}:
        raise ValueError("Unexpected services in the SimpliSave stack.")
    for service in services.values():
        if service.get("ports") or service.get("privileged") or service.get("network_mode") == "host":
            raise ValueError("Refusing host networking, published ports or privileged containers.")
    if services["budget"].get("network_mode") != "service:tailnet":
        raise ValueError("The app must share the private Tailscale network namespace.")


def private_route():
    def routes():
        return json.loads(run(*TS, "serve", "status", "--json", output=True)) or {}
    state = json.loads(run(*TS, "status", "--json", output=True))
    dns = state.get("Self", {}).get("DNSName", "").rstrip(".")
    if state.get("BackendState") != "Running" or not dns:
        raise ValueError("Complete device approval and enable MagicDNS, then retry.")
    config = routes()
    if (config.get("TCP") or {}).get("443"):
        check_config(config, 443, active=True)
    else:
        check_config(config, 443)
        run(*TS, "serve", "--bg", "--https=443", "http://127.0.0.1:8080")
        check_config(routes(), 443, active=True)
    Path(".serve-host").write_text(dns + "\n", encoding="utf8")
    print(f"Verified private Serve configuration. Open https://{dns}/ from your own device.")


def install():
    os.chdir(Path(__file__).resolve().parent)
    os.umask(0o077)
    if os.geteuid() != 0 or shutil.which("pveversion"):
        raise ValueError("Run as root inside the Docker guest, never on the Proxmox host.")
    if not Path(".env").exists():
        if any(os.path.lexists(p) for p in ("data", "backups", ".serve-host")):
            raise ValueError("Existing data found. Restore the original .env before continuing.")
        if run("docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=simplisave", output=True):
            raise ValueError("An existing SimpliSave stack is already present.")
        if run("docker", "volume", "ls", "-q", "--filter", "label=com.docker.compose.project=simplisave", output=True):
            raise ValueError("An existing SimpliSave volume is already present.")
        login = check_login(input("First member's Tailscale email: "))
        with open(".env", "x", encoding="utf8") as env:
            env.write("COMPOSE_FILE=compose.guest.yaml\nCOMPOSE_PROJECT_NAME=simplisave\n")
            env.write(Path(".env.example").read_text().replace("replace-with-your-tailnet-login", login))
    config = json.loads(run(*COMPOSE, "config", "--format", "json", output=True))
    validate_stack(config)
    for directory in ("data", "backups"):
        if not os.path.lexists(directory):
            run("install", "-d", "-o", "10001", "-g", "10001", "-m", "0700", directory)
    run(*COMPOSE, "up", "-d", "--build", "--wait", "--wait-timeout", "180")
    # Compose's healthcheck has tested the member. Verify an anonymous request fails too.
    run(*COMPOSE, "exec", "-T", "budget", "python", "-c", """
from urllib.request import urlopen
from urllib.error import HTTPError
try:
    urlopen('http://127.0.0.1:8080/healthz', timeout=5)
except HTTPError as exc:
    if exc.code != 401:
        raise
else:
    raise SystemExit('Anonymous health check unexpectedly succeeded')
""")
    print("Approve the SimpliSave device in your own tailnet using the link below.", flush=True)
    run(*TS, "up", "--hostname=simplisave", "--accept-dns=false", "--timeout=5m")
    private_route()


if __name__ == "__main__":
    try:
        install()
    except (ValueError, OSError, subprocess.CalledProcessError, EOFError, KeyError) as exc:
        sys.exit("Install stopped: " + str(exc))
