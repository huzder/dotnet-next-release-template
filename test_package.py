"""Offline integration test against a real SDK-built package."""
import json
from pathlib import Path
import sys
from io import BytesIO
from zipfile import ZipFile
from unittest.mock import patch
from subprocess import CompletedProcess
import shutil

sys.path.insert(0, str(Path(__file__).parent / '.github/scripts'))
from package import inspect as read_package, check_payload, notes

package = Path(sys.argv[1])
metadata = json.loads(Path(sys.argv[2]).read_text())
name, version, text = read_package(package, metadata)
for extra in ['other.dll', '.signature.p7s']:
    remote = BytesIO(package.read_bytes())
    with ZipFile(remote, 'a') as archive:
        archive.writestr(extra, b'sample')
    if extra == 'other.dll':
        try:
            check_payload(package, remote)
        except ValueError:
            pass
        else:
            raise AssertionError('Different package accepted')
    else:
        check_payload(package, remote)


def fake_download(cmd, **kwargs):
    if cmd[0] == 'curl':
        shutil.copyfile(package, cmd[cmd.index('-o')+1])
    return CompletedProcess(cmd, 0)


with patch('package.subprocess.run', return_value=CompletedProcess([], 1)):
    assert notes([package], metadata, '1') is None
with patch('package.subprocess.run', side_effect=fake_download):
    result = notes([package], metadata, '1')
    assert result.startswith(text.rstrip() + '\n\n## NuGet.org')
    assert f'https://www.nuget.org/packages/{name}/{version}' in result
    print(result)
