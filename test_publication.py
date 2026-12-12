"""Run workflow shell steps offline using stand-ins for GitHub and NuGet (PyYAML)."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import yaml

root = Path(__file__).parent / '.github/workflows'
release = yaml.safe_load((root/'release.yml').read_text())['jobs']
finish = yaml.safe_load((root/'finish.yml').read_text())['jobs']['finish']
assert [name for name, job in release.items() if job.get('permissions', {}).get('id-token')=='write'] == ['publish']
assert not any(s.get('uses','').startswith('actions/checkout') for s in release['publish']['steps'])
assert 'failure' in release['finalize']['if'] and '!cancelled()' in release['finalize']['if']
assert 'publication_failed' in release['finalize']['with']
push = release['publish']['steps'][-1]['run']
edit = finish['steps'][-1]['run']
with tempfile.TemporaryDirectory() as tmp:
    folder=Path(tmp)
    meta=folder/'release-files/release-metadata'
    meta.mkdir(parents=True)
    (folder/'packages').mkdir()
    (folder/'packages/demo.nupkg').touch()
    env=dict(os.environ, RUNNER_TEMP=tmp, SOURCE_RUN='100', GITHUB_STEP_SUMMARY=str(folder/'summary'))
    for name,script in {
        'git':'if [[ "$1" == rev-parse ]]; then echo abc; fi',
        'dotnet':'''[[ "$1 $2" == "nuget push" && "$3" == "$RUNNER_TEMP/packages/demo.nupkg" ]] || exit 2
[[ "$*" == *https://api.nuget.org/v3/index.json* ]] || exit 3
exit "$EXIT"''',
        'gh':'''set -eu
[[ "$1" == release && "$3" == v1.2.3 ]]
case "$2" in
view) cat state ;;
edit)
  [[ "$*" == *"--notes-file"* ]]
  jq --rawfile text "${!#}" --arg flags "$*" '.body=$text |
    if ($flags|contains("--draft=false")) then .isDraft=false | .isPrerelease=($flags|contains("--prerelease=true") or contains("--prerelease ")) else . end' state > changed
  mv changed state
  echo "$*" >> edits ;;
*) exit 9 ;;
esac'''
    }.items():
        path=folder/name
        path.write_text('#!/bin/bash\n'+script+'\n')
        path.chmod(0o700)
    env['PATH']=tmp+':'+env['PATH']
    for code in ('0','1'):
        result=subprocess.run(['bash','-ec',push],cwd=tmp,env=dict(env,EXIT=code,NUGET_API_KEY='dummy'))
        assert result.returncode==int(code)
    (meta/'nuget-release.json').write_text(json.dumps(dict(tag='v1.2.3',revision='abc',issue=42,readme='# Changes')))
    state=folder/'state'
    draft=dict(body='<!-- next-release:v2 -->\n<!-- issue:42 -->',isDraft=True,isPrerelease=False,url='example')
    def run(failed,notes=''):
        (folder/'notes.md').write_text(notes)
        subprocess.run(['bash','-eo','pipefail','-c',edit],cwd=tmp,check=True,
                       env=dict(env,PUBLICATION_FAILED=str(failed).lower()))
        return json.loads(state.read_text())
    state.write_text(json.dumps(draft))
    pre=run(True)
    assert not pre['isDraft'] and pre['isPrerelease'] and pre['body'].startswith('# Changes')
    assert 'https://www.nuget.org/packages/' not in pre['body']
    assert '--latest=false' in (folder/'edits').read_text()
    assert run(True)==pre
    assert 'nuget-run:100' in run(False)['body']
    final='# Changes\n\nhttps://www.nuget.org/packages/demo/1.2.3'
    stable=run(False,final)
    assert stable['body']==final and not stable['isPrerelease'] and not stable['isDraft']
    assert run(True)==stable
    state.write_text(json.dumps(draft))
    assert run(False)['isDraft']
    assert run(False,final)==stable
    print('OK: push, failure, prerelease, retry, promotion, stable, indexing')
