"""Build private Phi Duo v2 packs from Android 161 resources."""
import argparse
from contextlib import nullcontext
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile, ZipInfo

import import_chapter
import import_effects
import import_events
import import_message


class Extracted:
    """Read the original APK paths without repacking an extracted assets tree."""
    def __init__(self, root):
        self.root = root.resolve()
        self.NameToInfo = {}
        for folder in ('aa', 'bin/Data'):
            for path in (self.root / 'assets' / folder).rglob('*'):
                if path.is_file() and path.resolve().is_relative_to(self.root):
                    name = path.relative_to(self.root).as_posix()
                    entry = ZipInfo(name)
                    entry.file_size = path.stat().st_size
                    self.NameToInfo[name] = entry

    def infolist(self):
        return self.NameToInfo.values()

    def read(self, item):
        name = item.filename if isinstance(item, ZipInfo) else item
        path = (self.root / self.NameToInfo[name].filename).resolve()
        if not path.is_relative_to(self.root):
            raise ValueError(name)
        return path.read_bytes()


def level(source, name):
    prefix = name.lower()
    profile = import_effects.PROFILES[prefix]
    bundle = import_message.load_bundle(source, 'LevelMod/' + name + 'LevelEffects')
    for obj in bundle.objects:
        if obj.type.name == 'MonoBehaviour':
            data = obj.read_typetree()
            if 'vignetteRadius' in data:
                return dict(version=2, **profile, **import_effects.timeline_data(data),
                            **import_effects.resources(source, prefix, profile['passes']))
    raise ValueError(f'Missing {name} timeline')


BUILDERS = {
    'Hate': lambda source: level(source, 'Hate'),
    'DesultorySignals': lambda source: level(source, 'DesultorySignals'),
    'Message': import_message.build,
    **{name: (lambda source, key=name: import_chapter.build(source, key))
       for name in import_chapter.SONGS},
    'Retribution': import_events.retribution,
    'Qzk': import_events.qzk,
}


def write_pack(folder, pack):
    target = folder / (pack['songId'] + '.json')
    raw = json.dumps(pack, allow_nan=False, separators=(',', ':')).encode()
    if len(raw) > 32 * 1024 * 1024:
        raise ValueError('Pack exceeds 32 MiB')
    for name, keys in pack['tracks'].items():
        if not keys or any(a[0] >= b[0] for a, b in zip(keys, keys[1:])):
            raise ValueError(f'Invalid timeline: {name}')
    with NamedTemporaryFile(dir=folder, delete=False) as f:
        tmp = Path(f.name)
    try:
        tmp.write_bytes(raw)
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)
    print(target, len(raw), 'bytes', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='APK or extracted directory containing assets/')
    parser.add_argument('output', type=Path, help='Parent of local-effects/ (no EXE required)')
    parser.add_argument('--only', nargs='+', choices=BUILDERS, help='Default: all songs')
    args = parser.parse_args()
    if not args.source.exists():
        parser.error(f'Input not found: {args.source}')
    folder = args.output / 'local-effects'
    folder.mkdir(parents=True, exist_ok=True)
    failed = []
    with (nullcontext(Extracted(args.source)) if args.source.is_dir() else ZipFile(args.source)) as source:
        if 'assets/aa/catalog.json' not in source.NameToInfo:
            parser.error('Missing assets/aa/catalog.json. Select the parent of assets/.')
        for name in dict.fromkeys(args.only or BUILDERS):
            try:
                write_pack(folder, BUILDERS[name](source))
            except Exception as exc:
                failed.append(name)
                print(f'{name}: {type(exc).__name__}: {exc}', flush=True)
    if failed:
        parser.exit(1, 'Failed: ' + ', '.join(failed) + '\n')


if __name__ == '__main__':
    main()
