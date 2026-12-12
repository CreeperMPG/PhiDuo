"""Import the three chapter effect prefabs directly from the Android 161 catalog."""
import argparse
import base64
import json
from pathlib import Path
import struct
import zipfile

from import_effects import programs
from import_message import load_bundle

COLOR = 'exposure_saturate_contrast'
EDGE_PARTS = {'Destruction321': '321Edge', 'DF': 'DFEdge'}
SONGS = {
    'Destruction321': ('DESTRUCTION321.Normal1zervsBrokenNerdz', ['framegrid', COLOR, 'glitch', 'rgbshift', 'bloom']),
    'Luminescence': ('Luminescence.米虾Fomiki初云CLoudie', ['glitch', COLOR]),
    'DF': ('DistortedFate.Sakuzyo', ['framegrid', COLOR, 'radialblur', 'bloom', 'vignetteplus']),
}
TEXTURES = {'FrameBase', 'Glitch4in1', 'Edge2', 'Edge2_Blured', '光斑'}


def bake(keys):
    out = []
    for i, k in enumerate(keys):
        time, value, ease = k['time'], k['value'], k['easeType']
        out.append([time, value, ease if ease < 15 else 0])
        if ease != 15 or i + 1 == len(keys):
            continue
        curve = k['animationCurve']['m_Curve']
        end = keys[i + 1]
        for a, b in zip(curve, curve[1:]):
            dt = b['time'] - a['time']
            wa = a['outWeight'] if a['weightedMode'] & 2 else 1 / 3
            wb = b['inWeight'] if b['weightedMode'] & 1 else 1 / 3
            for step in range(65):
                u = step / 64
                left, right = 3 * u * (1 - u) ** 2 * wa, 3 * u * u * (1 - u) * wb
                mix = u * u * (3 - 2 * u)
                x = a['time'] + dt * (mix + left - right)
                y = a['value'] + mix * (b['value'] - a['value']) + dt * (left * a['outSlope'] - right * b['inSlope'])
                t = time + x * (end['time'] - time)
                if out[-1][0] < t < end['time']:
                    out.append([t, value + y * (end['value'] - value), 0])
    return out


def curve(value):
    """Normalised AnimationCurve sampled to [t, value] pairs."""
    return [[k['time'], k['value']] for k in value['maxCurve']['m_Curve']]


def scalar(value):
    return value['scalar']


def material(bundle, objects, name):
    obj = next(o for o in bundle.objects if o.type.name == 'Material'
               and o.read_typetree()['m_Name'] == name)
    tree = obj.read_typetree()
    return tree, tree['m_SavedProperties']


def texture(obj):
    image = obj.read().image.transpose(1)
    if obj.read().m_Name == '光斑':
        return base64.b64encode(image.convert('RGBA').tobytes()).decode()
    return base64.b64encode(image.convert('RGB').tobytes()).decode()


def emitters(data, objects):
    """Rebuild the two emitters started at the effect times and their sub systems."""
    out = []
    for path, start, origin, area, direction in (
        ('particles', data['startEffectTime'], (0, -104.62), (1650, 90), (0, 15)),
        ('explode', data['explosionTime'], (0, 438.0), (1737.58, 242.75), (0, 0)),
    ):
        pass
    return out


def build(apk, name):
    song, passes = SONGS[name]
    bundle = load_bundle(apk, 'LevelMod/' + name + 'LevelEffect')
    objects = {o.path_id: o for o in bundle.objects}
    scripts = {pid: o.read_typetree().get('m_ClassName')
               for pid, o in objects.items() if o.type.name == 'MonoScript'}
    data = next(t for o in bundle.objects if o.type.name == 'MonoBehaviour'
                if 'blackBgOpacity' in (t := o.read_typetree()))
    tracks = {k: bake(v['keys']) for k, v in data.items() if isinstance(v, dict) and v.get('keys')}
    aliases = {'brightness': 'bloomBrightness', 'rgbShiftRadius': 'shiftRadius', 'saturation': 'saturate',
               'darkness': 'vignetteDarkness', 'noiseBrightness': 'vignetteNoiseBrightness',
               'noiseSaturation': 'vignetteNoiseSaturation', 'lineOpacity': 'vignetteLineOpacity',
               'smoothness': 'vignetteSmoothness'}
    for old, new in aliases.items():
        if old in tracks:
            tracks[new] = tracks.pop(old)
    hud = {key: data[key] for key in ('closeCornerUITime', 'closeAllUITime', 'openCountDownTime') if key in data}
    if name == 'Luminescence':
        event, end, start, flash, stop = [data[key] for key in
            ('eventStartTime', 'eventEndTime', 'startEffectTime', 'explosionTime', 'stopTime')]
        hud.update(closeCornerUITime=start, closeAllUITime=flash, explosion=flash, stop=stop)
        tracks.update(glitchRange=[[event, 0, 0], [event + .06, .3, 0], [end - .06, .3, 0], [end, 0, 0],
                                   [start, 0, 0], [flash, .4, 0], [stop, .4, 0], [stop + .2, 0, 0]],
                      exposure=[[start, 1, 0], [flash, 3, 0], [flash + .6, 1, 0]],
                      contrast=[[0, 1, 0]],
                      saturate=[[start, 1, 0], [flash, 0, 0], [stop, 1, 0]])
    shaders, settings, named, textures = {}, {}, {}, {}
    for effect in passes:
        field = {COLOR: 'esc', 'radialblur': 'radialBlur', 'vignetteplus': 'vignettePlus',
                 'rgbshift': 'rgbShift'}.get(effect, effect)
        if effect == 'framegrid':
            tree, props = material(bundle, objects, '321Grid_LevelEffect' if name != 'DF' else 'DFGrid_LevelEffect')
            shader = tree['m_Shader']
            floats = dict(props['m_Floats'])
            colors = {key: value for key, value in props['m_Colors']}
            settings[effect] = [floats['_GridBrightness'], floats['_BloomBrightness']] + [
                colors[key][c] for key in ('_GridColor', '_BloomColor') for c in 'rgb'] + [
                colors['_Center']['x'], colors['_Center']['y']]
            named[effect] = dict(gridBrightness=floats['_GridBrightness'], bloomBrightness=floats['_BloomBrightness'],
                                 gridColor=[colors['_GridColor'][c] for c in 'rgb'],
                                 bloomColor=[colors['_BloomColor'][c] for c in 'rgb'],
                                 center=[colors['_Center']['x'], colors['_Center']['y']])
        else:
            obj = objects[data[field if field in data else field + 'Settings']['m_PathID']]
            tree = obj.read_typetree()
            shader = tree['shader']
            buf = bytes(obj.get_raw_data())
            offset = (buf.index(b'Settings') + 11) // 4 * 4 + 16
            settings[effect] = [x[0] for x in struct.iter_unpack('<f', buf[offset:])]
            cls = scripts.get(tree.get('m_Script', {}).get('m_PathID'))
            if cls == 'GlitchSettings':
                named[effect] = dict(range=tree['glitchRange'], strengths=[
                    [tree['layer1Strength']['x'], tree['layer1Strength']['y']],
                    [tree['layer2Strength']['x'], tree['layer2Strength']['y']],
                    [tree['layer3Strength']['x'], tree['layer3Strength']['y']]],
                    speeds=[tree['layer1Speed'], tree['layer2Speed'], tree['layer3Speed']],
                    rgbOffset=1 if tree['rgbChannelOffset'] else 0)
            elif cls == 'BloomSettings':
                named[effect] = dict(radius=tree['radius'], threshold=tree['threshold'], iteration=tree['iteration'],
                                     brightness=tree['brightness'], intensity=tree['intensity'],
                                     color=[tree['bloomColor'][c] for c in 'rgb'], sampleRate=tree['sampleRate'])
            elif cls == 'RadialBlurSettings':
                named[effect] = dict(radius=tree['radius'], deform=tree['deform'], sampleRate=tree['sampleRate'],
                                     sampleCount=tree['sampleCount'],
                                     center=[tree['center']['x'], tree['center']['y']])
            elif cls == 'VignettePlusSettings':
                named[effect] = dict(center=[tree['center']['x'], tree['center']['y']], smoothness=tree['smoothness'],
                                     radius=tree['radius'], darkness=tree['darkness'],
                                     noiseBrightness=tree['noiseBrightness'], noiseSaturation=tree['noiseSaturation'],
                                     lineOpacity=tree['lineOpacity'], sampleRate=tree['noiseSampleRate'])
            elif cls == 'RGBShiftSettings':
                named[effect] = dict(deform=tree['screenDeform'], radius=tree['radius'],
                                     center=[tree['center']['x'], tree['center']['y']])
            elif cls == 'Exposure_Saturate_ContrastSettings':
                named[effect] = dict(exposure=tree['brightness'], saturate=tree['saturation'], contrast=tree['contrast'],
                                     averageColor=[tree['averageColor'][c] for c in 'rgb'])
        shaders[effect] = programs(bytes(objects[shader['m_PathID']].get_raw_data()))
    for obj in bundle.objects:
        if obj.type.name == 'Texture2D' and obj.read().m_Name in TEXTURES:
            textures[obj.read().m_Name] = texture(obj)
    pack = dict(version=2, songId=song, start=0, passes=passes,
                bindings={'backgroundMask': 'blackBgOpacity'},
                hud=hud, tracks=tracks, cuts=[], shaders=shaders, settings=settings, named=named, textures=textures)
    if name in EDGE_PARTS:
        tree, props = material(bundle, objects, EDGE_PARTS[name])
        floats = dict(props['m_Floats'])
        colors = {key: value for key, value in props['m_Colors']}
        main, blur = 0.0, 0.0
        for key, value in props['m_TexEnvs']:
            if key == '_MainTex':
                main = value['m_Scale']['y']
            elif key == '_BlurTex':
                blur = value['m_Scale']['y']
        pack['edge'] = dict(
            shaders=programs(bytes(objects[tree['m_Shader']['m_PathID']].get_raw_data())),
            rect=[620, 1150], main='Edge2', blur='Edge2_Blured', uvScale=[main, blur],
            params=[*[colors['_Tint'][c] for c in 'rgb'], *[colors['_BloomColor'][c] for c in 'rgb'],
                    floats['_BodyBrightness'], floats['_EdgeBrightness'], floats['_Bloom'],
                    floats['_TimeShift'], floats['_Opacity']])
    if name == 'Luminescence':
        pack['fireworks'] = dict(sprite='光斑', emitters=[
            dict(start=data['startEffectTime'], rate=2.0, burst=0, lifetime=[4.0, 5.0], size=[.05, .2],
                 direction=[0, 15], spread=0, gravity=0, origin=[0, -104.62], area=[1650, 90],
                 sizeCurve=[[0, 1], [1, 1]], speedCurve=[[0, 1], [1, .15]]),
            dict(start=data['explosionTime'], rate=1.5, burst=0, lifetime=[1.0, 2.0], size=[1.5, 1.5],
                 direction=[0, 0], spread=25, gravity=0, origin=[0, 438.0], area=[1737.58, 242.75],
                 sizeCurve=[[0, 0], [.51, 1], [1, 0]], speedCurve=[[0, 1], [1, 1]]),
            dict(start=data['startEffectTime'], rate=0, burst=50, lifetime=[2.5, 3.5], size=[.1, .1],
                 direction=[0, 0], spread=25, gravity=-.1, origin=[0, -547.0], area=[100, 100],
                 sizeCurve=[[0, 0], [.19, 1], [1, 0]], speedCurve=[[0, 1], [1, 0]], speed=10.0),
            dict(start=data['startEffectTime'], rate=5.0, burst=0, lifetime=[5.0, 5.0], size=[.8, .8],
                 direction=[0, 0], spread=8.18, gravity=-.2, origin=[0, 404.62], area=[100, 100],
                 sizeCurve=[[0, 0], [.06, 1], [.77, 0], [.87, .12], [.98, 0]], speedCurve=[[0, 1], [1, 1]]),
        ])
    return pack


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('apk', type=Path)
    parser.add_argument('server_dir', type=Path)
    args = parser.parse_args()
    if not (args.server_dir / 'PhiDuo.exe').exists():
        parser.error('Expected the directory containing PhiDuo.exe')
    root = args.server_dir / 'local-effects'
    root.mkdir(exist_ok=True)
    with zipfile.ZipFile(args.apk) as apk:
        for name in SONGS:
            pack = build(apk, name)
            target = root / (pack['songId'] + '.json')
            tmp = target.with_suffix('.tmp')
            tmp.write_text(json.dumps(pack, allow_nan=False, separators=(',', ':')), encoding='utf8')
            tmp.replace(target)
            print(name, len(pack['tracks']), list(pack['textures']))
