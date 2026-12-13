"""Offline importer for supported GLES3 level effects."""
import argparse
import base64
import json
from pathlib import Path
import re
import struct
import zipfile

import UnityPy
import lz4.block
import yaml

PROFILES = {
    'desultorysignals': dict(songId='DesultorySignals.technoplanet', start=64.5,
        passes=['grid', 'rgbshift', 'glitch', 'glitchdog', 'lensdistortion', 'bloom', 'dimensionslash', 'vignetteplus'],
        bindings={}),
    'hate': dict(songId='ハテ.rNFrums', start=0,
        passes=['glitch', 'rgbshift', 'vignetteplus', 'lensdistortion', 'exposure_saturate_contrast'],
        bindings={'convergence': 'conv', 'backgroundMask': 'bgAlpha'}),
}
BASE = 'assets/bin/Data/'


def timeline(path):
    docs = re.split(r'^--- .*$', path.read_text(encoding='utf-8'), flags=re.M)[1:]
    data = next(d for doc in docs if 'vignetteRadius:' in doc
                if (d := yaml.safe_load(doc)['MonoBehaviour']))
    return timeline_data(data)


def timeline_data(data):
    tracks = {}
    for name, track in data.items():
        if not isinstance(track, dict) or not track.get('keys'):
            continue
        keys = []
        for k in track['keys']:
            if k['separated'] or not 0 <= k['easeType'] <= 14 or (keys and keys[-1][0] >= k['time']):
                raise ValueError(f'Unsupported animation in {name}')
            keys.append([k['time'], k['value'], k['easeType']])
        tracks[name] = keys
    if 'endTime' in data:
        return dict(tracks=tracks, endTime=data['endTime'], cuts=[])
    return dict(tracks=tracks, freeze=data['freezeTime'],
                cuts=[data[f'slash{i}Info'] for i in range(1, 6)])


def programs(blob):
    # Unity stores a length-prefixed pair of stages in a compressed subprogram table.
    for i in range(blob.find(b'#version') // 4 * 4, 7, -4):
        length, size = struct.unpack_from('<II', blob, i - 8)
        if not 0 < size <= len(blob) - i or not size < length < 1000000:
            continue
        try:
            raw = lz4.block.decompress(blob[i:i+size], uncompressed_size=length)
        except lz4.block.LZ4BlockError:
            continue
        pairs = []
        for m in re.finditer(b'#ifdef VERTEX', raw):
            n = struct.unpack_from('<I', raw, m.start()-4)[0]
            stages = raw[m.start():m.start()+n].decode().split('#ifdef FRAGMENT')
            if len(stages) == 2 and all('#version 300 es' in s for s in stages):
                pairs.append([s[s.index('#version'):s.rindex('#endif')].replace(
                    'UNITY_SUPPORTS_UNIFORM_LOCATION 1', 'UNITY_SUPPORTS_UNIFORM_LOCATION 0')
                    for s in stages])
        if pairs:
            return pairs
    raise ValueError('Missing GLES3 program')


def resources(apk, prefix, passes):
    shaders, textures, settings = {}, {}, {}
    def objects(path):
        return UnityPy.load(apk.read(BASE + path)).objects

    manager = next(o for o in objects('globalgamemanagers') if o.type.name == 'ResourceManager')
    for key, ref in manager.read().m_Container.items():
        name = key.lower().split('/')[-1]
        if not name.startswith(prefix) or not name.endswith('settings'):
            continue
        effect = name[len(prefix):-8]
        if effect not in passes:
            continue
        path = manager.assets_file.externals[ref.file_id-1].path
        asset = next(o for o in objects(path) if o.path_id == ref.path_id)
        buf = bytes(asset.get_raw_data())
        # Serialized settings start after the aligned name, enabled flag and shader PPtr.
        start = (buf.index(b'Settings') + 11) // 4 * 4 + 16
        settings[effect] = [v[0] for v in struct.iter_unpack('<f', buf[start:])]
        for ext in asset.assets_file.externals:
            if ext.path.startswith('global') or BASE + ext.path not in apk.NameToInfo:
                continue
            for obj in objects(ext.path):
                if obj.type.name == 'Shader':
                    shaders[effect] = programs(bytes(obj.get_raw_data()))
                elif obj.type.name == 'Texture2D':
                    tex = obj.read()
                    # Both scalar maps are sampled as .x, not luminance.
                    image = tex.image.transpose(1)
                    pixels = image.convert('RGB') if tex.m_Name == 'Glitch4in1' else image.getchannel('R')
                    textures[tex.m_Name] = base64.b64encode(pixels.tobytes()).decode()
                elif obj.type.name == 'Texture2DArray':
                    raw = bytes(obj.get_raw_data())
                    if raw[4:22] == b'WireNoise_R8_Array':
                        w, h, depth = struct.unpack_from('<III', raw, 40)
                        size = w*h*depth
                        if (w,h,depth) != (1024,1024,11) or len(raw) < 96+size:
                            raise ValueError('Unexpected noise array')
                        textures['wire'] = base64.b64encode(raw[96:96+size]).decode()
    if not set(passes).difference({'grid'}) <= shaders.keys():
        raise ValueError(f'Missing shader in {list(shaders)}')
    if 'grid' not in passes:
        return dict(shaders=shaders, textures=textures, settings=settings)
    # The UI grid is a separate material, outside the camera's effect list.
    shader_path = manager.assets_file.externals[manager.read().m_Container['grid/desultorysignals_grid'].file_id-1].path
    for entry in apk.infolist():
        if not entry.filename.startswith(BASE) or not 128 < entry.file_size < 4096:
            continue
        raw = apk.read(entry)
        if b'DesultorySignals_Grid' not in raw or b'_ScaleSpeed' not in raw:
            continue
        mat = UnityPy.load(raw).objects[0]
        buf = bytes(mat.get_raw_data())
        def prop(key, count=1, skip=0):
            offset = (buf.index(key) + len(key) + 3) // 4 * 4 + skip
            return list(struct.unpack_from(f'<{count}f', buf, offset))
        tex = objects(mat.assets_file.externals[1].path)[0].read()
        textures['grid'] = base64.b64encode(tex.image.transpose(1).convert('RGB').tobytes()).decode()
        shaders['grid'] = programs(bytes(objects(shader_path)[0].get_raw_data()))
        settings['grid'] = (prop(b'_MainTex', 4, 12) + prop(b'_GridColor', 3) + prop(b'_BloomColor', 3)
                            + prop(b'_GridBrightness') + prop(b'_BloomBrightness') + prop(b'_ScaleSpeed'))
        break
    if len(shaders) != 8 or not {'Glitch4in1','wire','GlitchMap','DisplaceMap'} <= textures.keys():
        raise ValueError(f'Incomplete assets: {list(shaders)}, {list(textures)}')
    return dict(shaders=shaders, textures=textures, settings=settings)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for arg in ('prefab', 'apk', 'server_dir'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    if not (args.server_dir / 'PhiDuo.exe').exists():
        parser.error('Expected the directory containing PhiDuo.exe')
    prefix = args.prefab.stem.lower().removesuffix('leveleffects')
    profile = PROFILES[prefix]
    with zipfile.ZipFile(args.apk) as archive:
        pack = dict(version=2, **profile, **timeline(args.prefab),
                    **resources(archive, prefix, profile['passes']))
    folder = args.server_dir / 'local-effects'
    folder.mkdir(exist_ok=True)
    target = folder / (profile['songId'] + '.json')
    temp = target.with_suffix('.tmp')
    temp.write_text(json.dumps(pack, allow_nan=False, separators=(',', ':')), encoding='utf8')
    temp.replace(target)
    print(target, len(pack['shaders']), 'shaders,', target.stat().st_size, 'bytes')
