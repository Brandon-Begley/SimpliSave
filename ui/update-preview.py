"""Refresh shared dashboard assets in the downloadable, single-file demo."""
from base64 import b64encode
from pathlib import Path
import re

ui = Path(__file__).resolve().parent
preview = ui.parent / "Preview.html"
text = preview.read_text(encoding="utf8")
# Keep both the favicon and the header image embedded for file:// use.
logo = "data:image/svg+xml;base64," + b64encode((ui / "public/simplisave.svg").read_bytes()).decode("ascii")
for tag in ('<link rel="icon" href="', '<div class="brand"><img src="'):
    text, count = re.subn(re.escape(tag) + '[^"]*"', tag + logo + '"', text)
    if count != 1:
        raise ValueError("Missing preview brand element: " + tag)

for start, end, files in [
    ("/* BEGIN DASHBOARD */", "/* END DASHBOARD */", ["src/dashboard.css"]),
    ("// BEGIN LEDGER", "// END LEDGER", ["public/ledger.js", "public/banks.js", "public/household.js", "public/finance.js"]),
]:
    assets = "".join((ui / name).read_text(encoding="utf8") for name in files)
    text = text[:text.index(start) + len(start)] + "\n" + assets + text[text.index(end):]
preview.write_text(text, encoding="utf8")
