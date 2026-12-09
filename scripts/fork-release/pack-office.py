"""Repack the pinned LibreOffice Kit release for the fork's npm scope."""

import base64
import gzip
import hashlib
import io
import json
import os
import re
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path


PIN = json.loads(Path(__file__).with_name('upstream-artifacts.json').read_text())['libreoffice-kit']
UPSTREAM = '@deepseek-ai/'


def repack(name, integrity, scope, destination):
    version = PIN['version']
    filename = f'{name}-{version}.tgz'
    archive = destination / f'{scope[1:]}-{filename}'
    with tempfile.TemporaryFile() as original:
        digest = hashlib.sha512()
        with urllib.request.urlopen(f'https://registry.npmjs.org/{UPSTREAM}{name}/-/{filename}', timeout=90) as response:
            while data := response.read(1024 * 1024):
                digest.update(data)
                original.write(data)
        if 'sha512-' + base64.b64encode(digest.digest()).decode() != integrity:
            raise ValueError(f'Upstream archive integrity mismatch: {name}')
        original.seek(0)
        with tarfile.open(fileobj=original, mode='r:gz') as source:
            manifest = json.load(source.extractfile('package/package.json'))
            if manifest['name'] != UPSTREAM + name or manifest['version'] != version:
                raise ValueError(f'Unexpected archive identity: {name}')
            manifest['name'] = f'{scope}/{name}'
            manifest['publishConfig'] = {'access': 'public'}
            if name == 'libreoffice-kit':
                manifest['optionalDependencies'] = {
                    key.replace(UPSTREAM, f'{scope}/', 1) if key.startswith(UPSTREAM) else key: value
                    for key, value in manifest['optionalDependencies'].items()
                }
            notice = (
                f'This package redistributes LibreOffice Kit {version} from {UPSTREAM}{name}.\n'
                f'Corresponding upstream source and license: {PIN["source"]}\n'
                'Engine binaries, signatures, source notices, and upstream receipts are preserved.\n'
                'In the Node entry bundle, ENGINE_PREFIX uses the npm scope in this package manifest.\n'
                'The engine packages include their upstream source and license information.\n'
            )
            with archive.open('wb') as output, gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode='w|', format=tarfile.PAX_FORMAT) as target:
                    for member in source:
                        data = source.extractfile(member) if member.isfile() else None
                        if member.name == 'package/package.json':
                            data = io.BytesIO((json.dumps(manifest, indent=2) + '\n').encode())
                            member.size = data.getbuffer().nbytes
                        elif name == 'libreoffice-kit' and member.name in {
                            'package/lib/index.js', 'package/lib/editor.js', 'package/lib/cli.js',
                        }:
                            old = b'const ENGINE_PREFIX = "@deepseek-ai/libreoffice-kit";'
                            body = data.read()
                            if body.count(old) != 1:
                                raise ValueError(f'Unexpected engine lookup in {member.name}')
                            new = old.replace(UPSTREAM.encode(), f'{scope}/'.encode())
                            data = io.BytesIO(body.replace(old, new))
                            member.size = data.getbuffer().nbytes
                        target.addfile(member, data)
                    extra = tarfile.TarInfo('package/FORK-SOURCE.txt')
                    body = notice.encode()
                    extra.size = len(body)
                    target.addfile(extra, io.BytesIO(body))
    print(archive.name, flush=True)
    return archive.name


def main():
    scope = os.environ['REBRAND_NPM_SCOPE']
    if not re.fullmatch(r'@[a-z0-9][a-z0-9-]*', scope) or scope == UPSTREAM[:-1]:
        raise ValueError('REBRAND_NPM_SCOPE must be the fork npm scope')
    destination = Path(sys.argv[1])
    destination.mkdir(parents=True, exist_ok=True)
    names = [repack(name, integrity, scope, destination) for name, integrity in PIN['artifacts'].items()]
    (destination / 'publish-order.txt').write_text('\n'.join(names) + '\n', newline='\n')


if __name__ == '__main__':
    main()
