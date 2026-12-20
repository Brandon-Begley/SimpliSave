"""First-time private install on an existing Linux Docker + Tailscale host."""
import argparse
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import urllib.error
import urllib.request


def run(*args, output=False):
    result = subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE if output else None)
    return result.stdout.strip() if output else None


def check_login(value):
    login = value.strip().lower()
    if len(login) > 100 or not re.fullmatch(r"[a-z0-9._+-]+@[a-z0-9.-]+", login):
        raise ValueError("Enter the exact Tailscale account email, not the server's SSH username.")
    return login


def check_config(config, port, active=False):
    """Refuse to replace an existing endpoint or share a Funnel listener."""
    suffix = ":" + str(port)
    tcp = (config.get("TCP") or {}).get(str(port))
    web = [v for k, v in (config.get("Web") or {}).items() if k.endswith(suffix)]
    if any(on and k.endswith(suffix) for k, on in (config.get("AllowFunnel") or {}).items()):
        raise ValueError("This port has Funnel enabled. Choose another HTTPS port.")
    if not active:
        if tcp is not None or web:
            raise ValueError("This Serve port is taken. Choose another HTTPS port.")
        for child in (config.get("Foreground") or {}).values():
            check_config(child, port)
        return
    if not tcp or not tcp.get("HTTPS") or len(web) != 1:
        raise ValueError("Could not verify the HTTPS listener. Check tailscale serve status.")
    proxy = web[0].get("Handlers", {}).get("/", {}).get("Proxy", "")
    if proxy.rstrip("/") != "http://127.0.0.1:8080":
        raise ValueError("Unexpected Serve destination. Check tailscale serve status.")


def check_local(login):
    url = "http://127.0.0.1:8080/healthz"
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        client.open(url, timeout=5).close()
    except urllib.error.HTTPError as exc:
        if exc.code != 401:
            raise
    else:
        raise ValueError("Local app did not reject anonymous access. Stopping before Serve.")
    with client.open(urllib.request.Request(url, headers={"Tailscale-User-Login": login}), timeout=5) as response:
        if json.load(response).get("status") != "ok":
            raise ValueError("App health check failed.")


def install(port):
    if not 1024 <= port <= 65535 or port == 8080:
        raise ValueError("Choose a free HTTPS port from 1024 to 65535, excluding 8080.")
    os.chdir(Path(__file__).resolve().parent)
    os.umask(0o077)
    sudo = [] if os.geteuid() == 0 else ["sudo"]
    if sudo:
        run("sudo", "-v")
    compose = [*sudo, "docker", "compose", "-p", "simplisave"]
    ts = [*sudo, "tailscale"]
    run(*compose, "version")
    if run(*sudo, "docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=simplisave", output=True):
        raise ValueError("SimpliSave already exists. Use the update instructions in README.md.")
    state = json.loads(run(*ts, "status", "--json", output=True))
    dns = state.get("Self", {}).get("DNSName", "").rstrip(".")
    if state.get("BackendState") != "Running" or not dns:
        raise ValueError("Sign in to Tailscale on this host and enable MagicDNS first.")
    def routes():
        return json.loads(run(*ts, "serve", "status", "--json", output=True)) or {}
    check_config(routes(), port)
    listeners = run("ss", "-H", "-ltn", output=True)
    if any(line.split()[3].endswith((":"+str(port), ":8080")) for line in listeners.splitlines()):
        raise ValueError("The requested HTTPS port or local port 8080 is in use. No route changed.")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 8080))
    if any(os.path.lexists(p) for p in (".env", "data", "backups")):
        raise ValueError("Existing installation files found. No files replaced. See README.md.")
    login = check_login(input("Your Tailscale login email (first SimpliSave member): "))
    url = f"https://{dns}:{port}/"
    print(f"Private address: {url}   First member: {login}")
    if input("Install SimpliSave on this host? [y/N] ").strip().lower() not in ("y","yes"):
        return
    # Build before creating persistent data. Keep credentials outside the build context.
    with open(".env", "x", encoding="utf8") as env:
        env.write(Path(".env.example").read_text().replace("replace-with-your-tailnet-login", login))
    try:
        run(*compose, "build")
    except (OSError, subprocess.CalledProcessError):
        Path(".env").unlink()
        raise
    run(*sudo, "install", "-d", "-o", "10001", "-g", "10001", "-m", "0700", "data", "backups")
    run(*compose, "up", "-d", "--wait", "--wait-timeout", "150")
    check_local(login)
    check_config(routes(), port)
    run(*ts, "serve", "--bg", "--https="+str(port), "http://127.0.0.1:8080")
    check_config(routes(), port, active=True)
    Path(".serve-host").write_text(dns + "\n", encoding="utf8")
    print("Private route verified. From your own signed-in device open", url)
    print("Open Household and add your partner's exact Tailscale login.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8444)
    args = parser.parse_args()
    try:
        install(args.port)
    except (ValueError, OSError, subprocess.CalledProcessError, EOFError) as exc:
        sys.exit("Install stopped: " + str(exc))
