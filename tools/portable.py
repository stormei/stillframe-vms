"""Build the standalone viewer. Only the Python standard library is required."""
from pathlib import Path
from base64 import b64encode
root=Path(__file__).resolve().parents[1]
src=root/'web/src'
media='data:video/webm;base64,'+b64encode((root/'web/static/workbench.webm').read_bytes()).decode()
html='<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+(root/'web/static/platform/inter.css').read_text()+'</style><script>'+(root/'web/static/platform/suite-ui.js').read_text()+'</script><title>Stillframe · Recording review</title><style>'+ (src/'style.css').read_text()+(root/'web/static/platform/theme.css').read_text()+'</style><body>'+ (src/'view.html').read_text()+'<script type="module">'+(src/'review.js').read_text()+'\nmountReview("'+media+'");</script></body></html>'
(root/'Stillframe.html').write_text(html)
