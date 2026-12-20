"""Resolve a member only from the identity provided by the loopback Serve proxy."""
from html import escape


def resolve_member(db, headers):
    if len(headers) != 1 or not headers[0].strip():
        return None, 401
    login = headers[0].strip().lower()
    if not db.execute("SELECT 1 FROM members WHERE login=?", (login,)).fetchone():
        return None, 403
    return login, 200


def access_page(status, headers):
    if status == 401:
        title = "Sign in with Tailscale"
        message = ("Connect this device to Tailscale with your own account, then open the "
                   "household HTTPS link on that device.")
    else:
        title = "Your login needs access"
        message = ("You’re signed into Tailscale as <strong>" + escape(headers[0].strip()) +
                   "</strong>. Ask an existing member to open Household and add this exact "
                   "login. Then try again on this device.")
    return f"""<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>{title} · SimpliSave</title>
    <style>
    body{{background:#101116;color:#f5f5fa;font:17px/1.6 system-ui;padding:8vw 5vw}}
    main{{margin:auto;max-width:480px;padding:30px;border-radius:18px;background:#1b1c23;overflow-wrap:anywhere}}
    h1{{font-size:28px;line-height:1.2}}a,b{{color:#b6a5ff}}
    </style><main><b>SimpliSave</b><h1>{title}</h1><p>{message}</p>
    <a href="/">Try again</a></main></html>"""
