"""Check the actual Vite entry and immutable resources shipped to a mobile host."""
from hashlib import sha256
from html.parser import HTMLParser
import re


class _Entry(HTMLParser):
    def __init__(self):
        super().__init__()
        self.profiles = []
        self.modules = []
        self.inline = False
        self.nonempty = False

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag in ('meta', 'script') and len(values) != len(attrs):
            raise ValueError('Ambiguous entry attributes.')
        if tag == 'meta' and values.get('name') == 'elynear-entry':
            self.profiles.append(values.get('content'))
        if tag == 'script' and values.get('type') == 'module':
            if 'src' in values and not values['src']:
                raise ValueError('Empty module URL.')
            self.modules.append(values.get('src'))
            self.inline = 'src' not in values

    def handle_data(self, data):
        if self.inline and data.strip():
            self.nonempty = True

    def handle_endtag(self, tag):
        if tag == 'script':
            self.inline = False


def verify_entry(document, mode, market, files=None):
    """An iOS self-contained entry has a single inline module instead of a URL."""
    entry = _Entry()
    entry.feed(document.decode('utf-8-sig'))
    entry.close()
    expected = mode + '/' + market
    if entry.profiles != [expected]:
        raise ValueError('Expected exactly one ' + expected + ' entry. Rebuild the frontend for this target.')
    if files is None:
        if entry.modules != [None] or not entry.nonempty or entry.inline:
            raise ValueError('Expected a self-contained iOS module.')
    else:
        src = entry.modules[0] if len(entry.modules) == 1 else None
        if not src or not re.fullmatch(r'/assets/[\w.-]+\.js', src) or src[1:] not in files:
            raise ValueError('Missing or ambiguous packaged entry module.')
    return expected


def verify_service_client(js):
    # The preview shares chunks with the real app, including the OAuth library.
    # Neither the presence of this library nor a server URL proves service mode.
    for token in ('elysium.auth.preview.', 'Login preview', '登录演示', '使用本机账号',
                  '演示验证码', '购买演示', '购买邮资（演示）', '示例人物与礼物', 'local demo login'):
        if token.encode() in js:
            raise ValueError('Test-only login or checkout found in service assets.')
    for token in ('/v1/auth/providers', 'X-Xijie-Login-Version', 'X-Xijie-Platform', 'X-Xijie-Market',
                  '/v1/sessions/current', '/v1/policies/current', 'getCapabilities', 'auth-account-start',
                  'auth-guest-links', 'NativeAuth', 'OfflineHome'):
        if token.encode() not in js:
            raise ValueError('Missing service capability: ' + token)


def web_hashes(web_root):
    root = web_root.resolve(strict=True)
    hashes = {}
    for path in root.rglob('*'):
        name = path.relative_to(root).as_posix()
        if path.is_symlink() or not path.resolve().is_relative_to(root):
            raise ValueError('Invalid web asset path: ' + name)
        if path.is_file():
            hashes[name] = sha256(path.read_bytes()).digest()
    return hashes


def verify_staged_web(web_root, files):
    """Compare in both directions. Published themes and host-specific error pages are separate."""
    def immutable(name):
        return name != 'release-offline.html' and (not name.startswith('world-themes/')
                or name == 'world-themes/builtin.json' or name.startswith('world-themes/builtin/'))

    staged = {name: value for name, value in web_hashes(web_root).items() if immutable(name)}
    if 'index.html' not in staged or not any(k.startswith('assets/') and k.endswith('.js') for k in staged):
        raise ValueError('Missing staged application entry.')
    packaged = {name: value for name, value in files.items() if immutable(name)}
    for name in sorted(staged.keys() | packaged.keys()):
        if staged.get(name) != packaged.get(name):
            raise ValueError('Stale or missing web asset: ' + name)
    return len(staged)
