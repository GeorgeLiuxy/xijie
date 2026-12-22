"""Locate the existing internal Android identity without generating or exporting any private key."""
from hashlib import sha256
import os
from pathlib import Path
import re
import subprocess
import sys


def internal_home(mobile, home, configured=None):
    if configured:
        folder = Path(configured).expanduser()
        if not folder.is_absolute():
            raise ValueError('XIJIE_INTERNAL_ANDROID_HOME must be an absolute directory.')
        return folder
    legacy = mobile / '.android-user-home'
    private = home / ('Library/Application Support/Elynear/Android/Internal' if sys.platform == 'darwin'
                      else '.elynear/android/internal')
    if (private / 'debug.keystore').is_file() or not (legacy / 'debug.keystore').is_file():
        return private
    return legacy


def require_signer(version, certificates):
    expected = version.get('internalSignerSha256', '')
    if not re.fullmatch('[a-f0-9]{64}', expected) or certificates != [expected]:
        raise ValueError('Wrong internal certificate. Keep the installed app and its data. Do not regenerate a key.')


def check_original_key(home, jdk, version):
    key = home / 'debug.keystore'
    if not key.is_file():
        raise ValueError(f'Original internal debug.keystore missing in {home}. Use --unsigned for build checks.')
    # This is Gradle's standard Android debug signing identity, never the Play upload identity.
    # keytool only reads its public certificate. Gradle must not create an unrelated debug key.
    tool = jdk / 'bin' / ('keytool.exe' if os.name == 'nt' else 'keytool')
    result = subprocess.run([str(tool), '-exportcert', '-alias', 'androiddebugkey', '-keystore', str(key)],
                            input=b'android\n', capture_output=True, timeout=20)
    if result.returncode or not result.stdout:
        raise ValueError('Unable to read the Android internal certificate. Check the original project directory.')
    require_signer(version, [sha256(result.stdout).hexdigest()])
