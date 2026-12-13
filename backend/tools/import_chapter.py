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
SONGS = {
    'Destruction321': ('DESTRUCTION321.Normal1zervsBrokenNerdz', ['framegrid', 'chapteredge', COLOR, 'glitch', 'rgbshift', 'bloom']),
    'Luminescence': ('Luminescence.米虾Fomiki初云CLoudie', [COLOR]),
    'DF': ('DistortedFate.Sakuzyo', ['framegrid', 'chapteredge', COLOR, 'radialblur', 'bloom', 'vignetteplus']),
}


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
            wa = a['outWeight'] if a['weightedMode'] & 2 else 1/3
            wb = b['inWeight'] if b['weightedMode'] & 1 else 1/3
            for step in range(65):
                u = step / 64
                left, right = 3*u*(1-u)**2*wa, 3*u*u*(1-u)*wb
                mix = u*u*(3-2*u)
                x = a['time'] + dt*(mix + left - right)
                y = a['value'] + mix*(b['value']-a['value']) + dt*(left*a['outSlope']-right*b['inSlope'])
                t = time + x*(end['time']-time)
                if out[-1][0] < t < end['time']:
                    out.append([t, value + y*(end['value']-value), 0])
    return out


def build(apk, name):
    song, passes = SONGS[name]
    bundle = load_bundle(apk, 'LevelMod/' + name + 'LevelEffect')
    objects = {o.path_id: o for o in bundle.objects}
    data = next(t for o in bundle.objects if o.type.name == 'MonoBehaviour'
                if 'blackBgOpacity' in (t := o.read_typetree()))
    tracks = {k: bake(v['keys']) for k,v in data.items() if isinstance(v,dict) and v.get('keys')}
    aliases = {'brightness':'bloomBrightness', 'rgbShiftRadius':'shiftRadius', 'saturation':'saturate',
               'darkness':'vignetteDarkness', 'noiseBrightness':'vignetteNoiseBrightness',
               'noiseSaturation':'vignetteNoiseSaturation', 'lineOpacity':'vignetteLineOpacity',
               'smoothness':'vignetteSmoothness'}
    for old,new in aliases.items():
        if old in tracks:
            tracks[new] = tracks.pop(old)
    hud = {key: data[key] for key in ('closeCornerUITime','closeAllUITime','openCountDownTime') if key in data}
    if name == 'Luminescence':
        event, end, start, flash, stop = [data[key] for key in
            ('eventStartTime','eventEndTime','startEffectTime','explosionTime','stopTime')]
        hud.update(closeCornerUITime=start, closeAllUITime=flash, explosion=flash, stop=stop)
        tracks.update(exposure=[[0,1,0]], contrast=[[0,1,0]], saturate=[[0,1,0]])
    if name == 'Destruction321':
        hud.update(endAlert='PhigrOS已崩溃\n\n模拟结束，谢谢你的参与。\n愿我们在塔中重聚。', destructAt=data['endTime'])
    shaders, settings, textures = {}, {}, {}
    for effect in passes:
        field = {COLOR:'esc','radialblur':'radialBlur','vignetteplus':'vignettePlus','rgbshift':'rgbShift'}.get(effect,effect)
        if effect == 'chapteredge':
            mat = next(o.read_typetree() for o in objects.values()
                       if o.type.name == 'Material' and 'Edge' in o.read().m_Name)
            shader = mat['m_Shader']
            props = mat['m_SavedProperties']
            floats = dict(props['m_Floats'])
            colors = dict(props['m_Colors'])
            scale = dict(props['m_TexEnvs'])['_MainTex']['m_Scale']
            settings[effect] = [scale['x'], scale['y']] + [floats[k] for k in
                ('_BodyBrightness','_EdgeBrightness','_Bloom','_TimeShift','_Opacity')] + [
                colors[key][c] for key in ('_Tint','_BloomColor') for c in 'rgb']
        elif effect == 'framegrid':
            mat = objects[data['gridMat']['m_PathID']].read_typetree()
            shader = mat['m_Shader']
            props = mat['m_SavedProperties']
            floats = dict(props['m_Floats'])
            colors = dict(props['m_Colors'])
            settings[effect] = [floats['_GridBrightness'], floats['_BloomBrightness']] + [
                colors[key][c] for key in ('_GridColor','_BloomColor','_Center') for c in 'rgb']
        else:
            obj = objects[data[field if field in data else field+'Settings']['m_PathID']]
            shader = obj.read_typetree()['shader']
            buf = bytes(obj.get_raw_data())
            start = (buf.index(b'Settings') + 11)//4*4 + 16
            settings[effect] = [x[0] for x in struct.iter_unpack('<f',buf[start:])]
        shaders[effect] = programs(bytes(objects[shader['m_PathID']].get_raw_data()))
    for obj in bundle.objects:
        if obj.type.name == 'Texture2D':
            tex = obj.read()
            if tex.m_Name in ('FrameBase','Edge2','Edge2_Blured','Glitch4in1'):
                pixels = tex.image.transpose(1).convert('RGB').tobytes()
                textures[tex.m_Name] = base64.b64encode(pixels).decode()
    return dict(version=2,songId=song,start=0,passes=passes,bindings={'backgroundMask':'blackBgOpacity'},
                hud=hud,tracks=tracks,cuts=[],shaders=shaders,settings=settings,textures=textures)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('apk',type=Path)
    parser.add_argument('server_dir',type=Path)
    args = parser.parse_args()
    if not (args.server_dir/'PhiDuo.exe').exists():
        parser.error('Expected the directory containing PhiDuo.exe')
    root = args.server_dir/'local-effects'
    root.mkdir(exist_ok=True)
    with zipfile.ZipFile(args.apk) as apk:
        for name in SONGS:
            pack = build(apk,name)
            target = root/(pack['songId']+'.json')
            tmp = target.with_suffix('.tmp')
            tmp.write_text(json.dumps(pack,allow_nan=False,separators=(',',':')),encoding='utf8')
            tmp.replace(target)
            print(name,len(pack['tracks']),list(pack['textures']))
