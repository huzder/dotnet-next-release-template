"""Validate the project-specific metadata contract at pack and release time."""
import json
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile
import xml.etree.ElementTree as ET
import re
import os
import tempfile


def inspect(path, data):
    with ZipFile(path) as local:
        manifest, = [p for p in local.namelist() if p.endswith('.nuspec')]
        meta = ET.fromstring(local.read(manifest)).find('{*}metadata')
        name = meta.findtext('{*}id')
        version = meta.findtext('{*}version').split('+')[0]
        if not all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*', s) for s in (name, version)):
            raise ValueError('Проверьте идентификатор и версию пакета')
        text = local.read(meta.findtext('{*}readme')).decode('utf-8-sig')
        if text != data['readme'] or any(meta.findtext('{*}'+k) != data['description']
                                         for k in ('description', 'releaseNotes')):
            raise ValueError('Метаданные пакета расходятся с выпуском')
        return name, version, text


def check_payload(path, published):
    with ZipFile(path) as local, ZipFile(published) as remote:
        files = set(local.namelist()) - {'.signature.p7s'}
        if files != set(remote.namelist()) - {'.signature.p7s'} or any(
                local.read(p) != remote.read(p) for p in files):
            raise ValueError('На NuGet.org опубликовано другое содержимое ' + path.name)


def notes(packages, data, attempts):
    links = []
    for package in packages:
        name, version, readme = inspect(package, data)
        wait = Path(__file__).resolve().parents[1]/'vendor/link-foundation/wait-for-nuget.mjs'
        result = subprocess.run(['node', str(wait), '--package-id', name, '--release-version', version,
                                 '--max-attempts', attempts, '--sleep-seconds', '30'],
                                env={'PATH': os.environ['PATH']}, stdout=sys.stderr)
        if result.returncode == 1:
            return None
        result.check_returncode()
        key = f'{name}/{version}/{name}.{version}.nupkg'.lower()
        with tempfile.TemporaryDirectory() as tmp:
            remote = Path(tmp)/'remote.nupkg'
            subprocess.run(['curl','-fsSL','--retry','3','--max-time','120','-o',str(remote),
                            'https://api.nuget.org/v3-flatcontainer/'+key], check=True)
            check_payload(package, remote)
        links.append(f'[{name} {version}](https://www.nuget.org/packages/{name}/{version})')
    return readme.rstrip() + '\n\n## NuGet.org\n\n' + '\n\n'.join(links)


if __name__ == '__main__':
    files = sorted(Path(sys.argv[1]).glob('*.nupkg'))
    if not files:
        sys.exit('Нет .nupkg. Проверьте NUGET_PROJECT и IsPackable.')
    metadata = json.loads(Path(sys.argv[2]).read_text())
    if len(sys.argv) == 3:
        for item in files:
            inspect(item, metadata)
    else:
        body = notes(files, metadata, sys.argv[3])
        if body:
            sys.stdout.write(body)
