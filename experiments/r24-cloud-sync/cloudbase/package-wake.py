"""Build the isolated SCF Event function from the installed, locked CloudBase signing library."""

import json
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def package(output):
    root = Path(__file__).resolve().parent
    lock = json.loads((root / 'package-lock.json').read_text())['packages']
    files = {
        'index.js': root / 'wake-entry.js',
        'repository-wake.mjs': root / 'repository-wake.mjs',
        'repository-notifier.mjs': root / 'repository-notifier.mjs',
    }
    # The signer's remaining JS imports are built into Node (including url).
    for name, runtime_files in {
        '@cloudbase/signature-nodejs': ['lib/*.js', 'LICENSE'],
        'clone': ['clone.js', 'LICENSE'],
        'is-stream': ['index.js', 'license'],
    }.items():
        path = Path('node_modules') / name
        installed = json.loads((root / path / 'package.json').read_text())
        if installed['version'] != lock[str(path)]['version']:
            raise ValueError(f'Run npm ci in {root} to install the locked {name}')
        for pattern in ['package.json', *runtime_files]:
            matches = sorted((root / path).glob(pattern))
            if not matches:
                raise ValueError(f'Missing installed files for {name}: {pattern}')
            for file in matches:
                files[file.relative_to(root).as_posix()] = file

    with ZipFile(output, 'x', ZIP_DEFLATED) as archive:
        for name, source in sorted(files.items()):
            item = ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            archive.writestr(item, source.read_bytes(), compress_type=ZIP_DEFLATED)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: python3 package-wake.py <new-function.zip>')
    package(Path(sys.argv[1]))
