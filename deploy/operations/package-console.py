"""Build a deterministic, allowlisted console bundle with Linux line endings."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import sys
import tarfile

root = Path(__file__).resolve().parents[2]
files = """accounts.mjs admin-server.mjs admin-store.mjs errors.mjs business.mjs
console.html console.js console.css editor.css editor.html editor.js elynear-ops.service admin.caddy
login-policy-api.mjs login-settings.html login-settings.js login-settings.css
control-socket.mjs memory-settings-api.mjs memory-settings.html memory-settings.js
text-settings-api.mjs text-settings.html text-settings.js text-settings.css
privacy-cases.mjs privacy-cases.html privacy-cases.js privacy-help.html privacy-help.js privacy.css
image-reviews-api.mjs image-reviews.html image-reviews.js image-reviews.css
governance-api.mjs governance.html governance.js governance.css
reports-api.mjs reports.html reports.js reports.css
delivery.mjs analytics.mjs store.mjs client-api.mjs content-api.mjs elynear-delivery.service app-operations.caddy
business-setup.sh business-check.sql business-grants.sql business-verify.sql
business-revoke.sql install.sh enable-edge.sh probe.sh""".split()
paths = ['deploy/operations/' + name for name in files] + ['frontend/public/elynear.png']
paths += ['deploy/world-themes/' + name for name in ['index.html','editor.css','editor.js','server.mjs','themes.mjs']]
paths += ['frontend/public/world-themes/builtin/' + name + '.webp'
          for name in ['tide-sunset','courtyard-day','isles-night','cabin-sunset']]
output = Path(sys.argv[1])
with tarfile.open(output, 'w', format=tarfile.USTAR_FORMAT) as tar:
    for name in sorted(paths):
        src = root / name
        data = src.read_bytes() if name.endswith(('.png','.webp')) else src.read_text(encoding='utf-8').encode()
        entry = tarfile.TarInfo(name)
        entry.size = len(data)
        entry.mode = 0o644
        tar.addfile(entry, BytesIO(data))
print(sha256(output.read_bytes()).hexdigest())
