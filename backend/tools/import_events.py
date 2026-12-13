"""Generate optional event packs from the Android 161 catalog."""
import base64
import json
import struct
import sys
import zipfile
from pathlib import Path
from import_message import load_bundle

VERT = """#version 300 es
in vec2 in_POSITION0,in_TEXCOORD0;
out vec2 uv;
void main(){uv=in_TEXCOORD0;gl_Position=vec4(in_POSITION0,0.,1.);}"""
FRAG = """#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D _MainTex;
"""

def pack(song, frag, uniforms):
    return dict(version=2, songId=song, start=0, passes=['eventFx'], cuts=[], settings={},
                bindings={}, tracks={}, textures={}, textureSpecs={},
                shaders={'eventFx': [[VERT, FRAG+frag]]}, customPasses={'eventFx':dict(uniforms=uniforms)})

def stream(clip):
    a = clip['m_MuscleClip']['m_Clip']['data']['m_StreamedClip']['data']
    def f(x):
        return struct.unpack('<f',struct.pack('<I',x))[0]
    while len(a)>1:
        for i in range(a[1]):
            yield max(0,f(a[0])),a[2+5*i],f(a[6+5*i])
        a=a[2+5*a[1]:]

def qzk(apk):
    objects=list(load_bundle(apk,'LevelMod/Qzk').objects)
    sprites={o.path_id:o.read().m_Name for o in objects if o.type.name=='Sprite'}
    clips={o.read().m_Name:o.read_typetree() for o in objects if o.type.name=='AnimationClip'}
    clip=clips['qzk']
    mapping=clip['m_ClipBindingConstant']['pptrCurveMapping']
    names=['QZK_'+str(i) for i in range(7)]
    body=''.join('uniform sampler2D '+n+';\n' for n in names)
    body+='uniform float frame, white, cover; void main(){vec4 c=texture(_MainTex,uv);'
    body+='vec2 p=(uv-.5)*vec2(max(1.,aspect*9./16.),max(1.,16./9./aspect))+.5;'
    body+='bool inside=all(greaterThanEqual(p,vec2(0.))) && all(lessThanEqual(p,vec2(1.)));'
    body='uniform float aspect;\n'+body
    for i,n in enumerate(names):
        body+=f'if(abs(frame-{i}.)<.5)c=mix(c,inside?texture({n},p):vec4(0.,0.,0.,1.),cover);'
    d=pack('QZKagoRequiem.tpazolite',body+'color=vec4(mix(c.rgb,vec3(1.),white),1.);}',
           dict(frame='sprite',white='fade',cover='cover',aspect='$aspect'))
    start=76.95
    d['scene']=dict(foregroundHud=True)
    d['customPasses']['eventFx'].update(samplers={n:n for n in names},**{'from':start,'until':start+7})
    for o in objects:
        if o.type.name=='Texture2D':
            tex=o.read()
            raw=tex.image.convert('RGB').resize((1280,720)).transpose(1).tobytes()
            d['textures'][tex.m_Name]=base64.b64encode(raw).decode()
            d['textureSpecs'][tex.m_Name]=dict(width=1280,height=720,channels=3)
    d['tracks']['sprite']=[[start+t,names.index(sprites[mapping[int(i)]['m_PathID']]),13]
                           for t,k,i in stream(clip) if k==1]
    for key,name in [('fade','WhiteFade'),('cover','BlackBg')]:
        d['tracks'][key]=[[start+t,x,3] for t,x in dict((t,x) for t,k,x in stream(clips[name])).items()]
    return d

def retribution(apk):
    d=pack('Retribution.nmyKryexe',"""
uniform float hp,red,lockFlash,amount;
void main(){
 vec3 c=texture(_MainTex,uv).rgb;
 float danger=1.-hp;
 float rim=smoothstep(.18,.71,length(uv-.5));
 c=mix(c,c*vec3(red,0.,0.),danger*amount);
 c+=vec3(1.,0.,0.)*rim*max(0.,1.-2.*hp)*amount;
 c=mix(c,vec3(1.,.15,.1),lockFlash);
 color=vec4(c,1.);
}""",dict(hp='hp',red='red',lockFlash='lockFlash',amount='amount'))
    d['tracks']={k:[[0,x,0]] for k,x in dict(hp=1,red=1,lockFlash=0,amount=0).items()}
    d['event']=dict(kind='survival',phases=[])
    for suffix,start,end,params in [
        ('',101.68,141.469,[[.9,.001628459272,.012],[.7,.001835141443,.013],[.6,.002103500983,.015]]),
        ('SecondPhase',40.421,101.68,[[1,.000284977021,.0048],[1,.000576304506,.0052],[1,.000897002881,.006]])]:
        y=load_bundle(apk,'LevelMod/RetributionEffect'+suffix)
        t=next(t for o in y.objects if o.type.name=='MonoBehaviour' and 'coverEffectCurve' in (t:=o.read_typetree()))
        d['event']['phases'].append(dict(start=start,end=end,red=t['endColor']['r'],lock=t.get('lockAnimMaxAlpha',0),
            params=dict(zip(['EZ','HD','IN'],params))))
    return d

if __name__=='__main__':
    root=Path(sys.argv[2])/'local-effects'
    root.mkdir(exist_ok=True)
    with zipfile.ZipFile(sys.argv[1]) as apk:
        for build in [retribution,qzk]:
            d=build(apk)
            target=root/(d['songId']+'.json')
            tmp=target.with_suffix('.tmp')
            tmp.write_text(json.dumps(d,allow_nan=False,separators=(',',':')),encoding='utf8')
            tmp.replace(target)
            print(target.name,target.stat().st_size)
