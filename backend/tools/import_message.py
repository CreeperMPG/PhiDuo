"""Build the local Message SP effect pack from the Android Addressables bundle."""
import argparse
import base64
import io
import json
from pathlib import Path
import struct
import zipfile

import UnityPy
from import_effects import programs, resources

SONG = 'Message.くるぶっこちゃん'
PASSES = ['glitch', 'exposure_saturate_contrast', 'lightband', 'bloom', 'vignetteplus', 'lensdistortion']


def load_bundle(apk, address):
    catalog = json.loads(apk.read('assets/aa/catalog.json'))
    keys, buckets, entries = (base64.b64decode(catalog[f'm_{name}DataString'])
                              for name in ('Key', 'Bucket', 'Entry'))
    cursor = 4
    refs = []
    found = None
    for _ in range(struct.unpack_from('<I', buckets)[0]):
        offset, count = struct.unpack_from('<II', buckets, cursor)
        cursor += 8
        refs.append(struct.unpack_from(f'<{count}i', buckets, cursor))
        cursor += count * 4
        if keys[offset] not in (0, 1):
            continue
        size = struct.unpack_from('<I', keys, offset + 1)[0]
        encoding = 'utf-16-le' if keys[offset] else 'utf8'
        if keys[offset + 5:offset + 5 + size] == address.encode(encoding):
            found = refs[-1][0]
    if found is None:
        raise ValueError(f'Missing address: {address}')
    dependency = struct.unpack_from('<i', entries, 12 + 28 * found)[0]
    index = struct.unpack_from('<i', entries, 4 + 28 * refs[dependency][0])[0]
    filename = catalog['m_InternalIds'][index].split('/')[-1]
    return UnityPy.load(apk.read('assets/aa/Android/' + filename))


def track(keys):
    result = []
    for i, key in enumerate(keys):
        t, value, ease = key['time'], key['value'], key['easeType']
        if key['separated'] or not 0 <= ease <= 15:
            raise ValueError('Unsupported Message key')
        result.append([t, value, 0 if ease == 15 else ease])
        if ease != 15:
            continue
        # Bake the weighted cubic Bezier in both time and value space.
        a, b = key['animationCurve']['m_Curve']
        end = keys[i + 1]
        for step in range(1, 129):
            u = step / 129
            v = 1 - u
            left = 3 * u * v * v * a['outWeight']
            right = 3 * u * u * v * b['inWeight']
            base = u * u * (3 - 2 * u)
            x = base + left - right
            y = base + left * a['outSlope'] - right * b['inSlope']
            result.append([t + x * (end['time'] - t), value + y * (end['value'] - value), 0])
    return result


def build(apk):
    bundle = load_bundle(apk, 'LevelMod/MessageLevelEffects')
    objects = {o.path_id: o for o in bundle.objects}
    data = next(d for o in objects.values() if o.type.name == 'MonoBehaviour'
                if 'kaleidoMix' in (d := o.read_typetree()))
    tracks = {k: track(v['keys']) for k, v in data.items() if isinstance(v, dict) and v.get('keys')}
    pack = resources(apk, 'message', PASSES)
    material = objects[data['kaleidoMat']['m_PathID']].read_typetree()
    pack['shaders']['kaleido'] = programs(bytes(objects[material['m_Shader']['m_PathID']].get_raw_data()))
    props = material['m_SavedProperties']
    uniforms = dict(props['m_Floats'])
    for key, color in props['m_Colors']:
        uniforms[key] = [color[c] for c in 'rgb']
    for key, tex in props['m_TexEnvs']:
        if not tex['m_Texture']['m_PathID']:
            continue
        uniforms[key + '_ST'] = [tex[field][axis] for field in ('m_Scale','m_Offset') for axis in 'xy']
        image = objects[tex['m_Texture']['m_PathID']].read().image.transpose(1).convert('RGB')
        pack['textures'][key] = base64.b64encode(image.tobytes()).decode()
    cube = next(o.read() for o in bundle.objects if o.type.name == 'Texture2D' and o.read().m_Name == 'Cube')
    if (cube.m_Width, cube.m_Height, cube.m_TextureFormat) != (256, 256, 19):
        raise ValueError('Expected 256x256 RGFloat particle sprite')
    alpha = bytes(round(255 * max(g, .55 * r)) for r, g in struct.iter_unpack('<ff', cube.image_data))
    pack['textures']['cube'] = base64.b64encode(alpha).decode()
    emitters = []
    for name in ('topParticleSystem', 'bottomParticleSystem'):
        obj = objects[data[name]['m_PathID']].read_typetree()
        emitters.append(dict(rate=obj['EmissionModule']['rateOverTime']['scalar'],
            lifetime=obj['InitialModule']['startLifetime']['scalar'],
            size=obj['InitialModule']['startSize']['scalar'],
            velocity=obj['VelocityModule']['y']['scalar'], force=obj['ForceModule']['y']['scalar']))
    return dict(version=2, songId=SONG, start=0, cuts=[], tracks=tracks, passes=PASSES,
                bindings={'convergence': 'conv', 'saturate': 'saturation', 'backgroundMask': 'bgAlpha'},
                scene={'showIllustration': False, 'blockArea': {'style': 'inherit', 'opacity': 1}},
                kaleido=uniforms,
                particles=emitters, particleStart=data['particleStartTime'], hideBackground=data['rawImageHideTime'],
                endTime=data['endTime'], **pack)


def export_chart(apk, path):
    def asset(name, kind):
        bundle = load_bundle(apk, f'Assets/Tracks/{SONG}.0/{name}')
        return next(o.read() for o in bundle.objects if o.type.name == kind)
    chart = bytes(asset('Chart_SP.json', 'TextAsset').m_Script)
    json.loads(chart)
    audio = next(iter(asset('music.wav', 'AudioClip').samples.values()))
    art = io.BytesIO()
    asset('Illustration.jpg', 'Texture2D').image.convert('RGB').save(art, 'JPEG', quality=94)
    with zipfile.ZipFile(path.with_suffix('.tmp'), 'w') as out:
        out.writestr('info.txt', 'Name: Message\nLevel: SP Lv.?\nChart: Chart_SP.json\nSong: music.wav\nPicture: illustration.jpg\n')
        out.writestr('Chart_SP.json', chart, compress_type=zipfile.ZIP_DEFLATED)
        out.writestr('music.wav', audio)
        out.writestr('illustration.jpg', art.getvalue())
    path.with_suffix('.tmp').replace(path)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('apk', type=Path)
    parser.add_argument('server_dir', type=Path)
    parser.add_argument('--with-chart', action='store_true')
    args = parser.parse_args()
    if not (args.server_dir / 'PhiDuo.exe').exists():
        parser.error('Expected the directory containing PhiDuo.exe')
    root = args.server_dir / 'local-effects'
    root.mkdir(exist_ok=True)
    with zipfile.ZipFile(args.apk) as apk:
        pack = build(apk)
        if args.with_chart:
            export_chart(apk, root / (SONG + '.SP.pez'))
    target = root / (SONG + '.json')
    temp = target.with_suffix('.tmp')
    temp.write_text(json.dumps(pack, allow_nan=False, separators=(',', ':')), encoding='utf8')
    temp.replace(target)
    print(target, len(pack['tracks']), 'tracks')
