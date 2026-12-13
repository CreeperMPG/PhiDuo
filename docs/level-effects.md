# 从 Android 资源生成 Phi Duo 特效包

Phi Duo 不分发游戏特效包。使用自己有权使用的 Android 161 版资源，在本地运行[转换工具](../backend/tools/build_effects.py)。生成的是 v2 JSON，每首歌一个文件。转换不需要启动后端，也不需要安装 Unity 或单独导出 Prefab。游玩时需要支持 WebGL 2 的浏览器和对应的谱面。

## 快速开始

### 1. 准备资源和 Python 环境

任选一种输入。

- **完整 APK**。直接提供 APK 文件路径。
- **已解包的资源目录**。提供包含 `assets` 的上一级目录。保留原文件名和相对路径，至少要有 `assets/aa/catalog.json`、`assets/aa/Android/` 下的原始资源包和 `assets/bin/Data/` 下的 Unity 数据。不要将多个版本的资源混用。仅导出 PNG、Shader 文本或 YAML 会丢失资源引用。

以下命令在仓库根目录的 PowerShell 中运行，使用 Python 3.11。虚拟环境放在后端的构建目录内，清理该目录后需重新安装依赖。

```powershell
py -3.11 -m venv .\backend\bin\effects-venv
$python = ".\backend\bin\effects-venv\Scripts\python.exe"
& $python -m pip install -r .\backend\tools\requirements.txt
$apk = "D:\Example\game.apk"
$server = "D:\Example\PhiDuo"
```

将 `$server` 换成实际运行的 `PhiDuo.exe` 所在目录，或任意独立输出目录。使用源码 Debug 构建时通常为 `.\backend\bin\Debug\net10.0`。

### 2. 生成特效包

以下两条命令任选一条。第一条从 APK 生成全部 8 个包，第二条演示从解包目录仅生成指定曲目。

```powershell
& $python -X utf8 .\backend\tools\build_effects.py "$apk" "$server"
& $python -X utf8 .\backend\tools\build_effects.py "D:\Example\Unpacked" "$server" --only Retribution Luminescence
```

| `--only` 参数（区分大小写） | 曲目 | 说明 |
| --- | --- | --- |
| `Hate` | ハテ | 镜头、黑幕和噪点 |
| `DesultorySignals` | Desultory Signals | 同一包用于各难度 |
| `Message` | Message | 仅 SP Lv.?，默认不生成谱面 |
| `Destruction321` | DESTRUCTION 3,2,1 | 含结尾事件 |
| `Luminescence` | Luminescence | 含烟花时间参数 |
| `DF` | Distorted Fate | 含倒计时和背景网格 |
| `Retribution` | Retribution | 一个包同时支持毁灭线和重生线 |
| `Qzk` | QZKago Requiem | 含 7 张画面及切换轨道 |

工具写入 `$server\local-effects\<songId>.json`，会替换同名文件。手动编辑过的包请提前备份。某首歌失败时其他歌曲继续生成，最后返回非零退出码并列出失败项。可用 `--only` 重试。新曲需要增加适配配置，详见[如何适配新曲](#如何适配新曲)。

### 3. 安装与验证

若直接写到后端程序旁，刷新网页即可。使用独立输出目录时，可将生成的 JSON 复制到目标程序旁的 `local-effects`，或在后端控制台逐个导入。批量导入可先把 JSON 打成 ZIP。

```powershell
Compress-Archive -Path "$server\local-effects\*.json" -DestinationPath "$server\my-effects.zip"
```

在目标程序的 `phiduo>` 提示符后执行以下命令，替换为实际路径。已有包默认跳过，更新时使用 `effect add --replace`。

```text
effect add "D:\Example\PhiDuo\my-effects.zip"
```

启动上述目录中的后端，在 PowerShell 中查看服务实际发现的本地包。

```powershell
$base = "http://localhost:19831/chart"
(Invoke-RestMethod "$base/effect_packs.json") |
    Where-Object { $_.localShader } |
    Select-Object songId, localShader
```

刷新网页，进入对应歌曲的确认页，勾选「启用特殊效果」并开始。Retribution 在下拉框中选择「毁灭线」或「重生线」。浏览器开发者工具的网络面板应显示对 `/chart/local-effects/<songId>.json` 的请求。前端会在当前页面复用已加载的包，重新导入后请刷新网页。

可以用以下片段做视觉检查。时间均为谱面时间。

- **ハテ IN** 从 98.8 秒到 104.38 秒观察背景逐渐变暗、镜头畸变和边缘过渡。背景黑幕应在音符下方。检查 121.63 秒后的噪点和对比度变化。
- **Desultory Signals AT** 在 83 秒附近观察放射线，108.1 秒观察切割，108.5 秒观察网格。146.753 秒后噪声和网格的部分运动停止，其他轨道继续采样。

两首歌启用本地包后都会隐藏游玩 HUD，左上角暂停热区仍可用。建议再关闭特效游玩一次，确认普通画面不受影响。

## 可选的专用转换方式

### 使用已导出的 YAML Prefab

如果需要替换ハテ或 Desultory Signals 的时间轴，使用下面的旧入口。保留原文件名，导出 UTF-8 Unity YAML，确认有 `--- !u!` 分隔的文档、`MonoBehaviour`、`vignetteRadius` 和 `keys`。着色器和纹理仍从同版 APK 读取。专用脚本使用上文的 Python 环境，`$server` 请指向已有的后端程序目录。

```powershell
$prefabs = "D:\Example\Prefabs"
& $python -X utf8 .\backend\tools\import_effects.py "$prefabs\HateLevelEffects.prefab" "$apk" "$server"
& $python -X utf8 .\backend\tools\import_effects.py "$prefabs\DesultorySignalsLevelEffects.prefab" "$apk" "$server"
```

### Message SP 的独立导入方式

使用上面的 Python 环境、`$apk` 和 `$server`。此脚本从 Android 161 的 Addressables 目录定位 `LevelMod/MessageLevelEffects`，直接读取预制体的序列化组件，不需要另行导出 YAML。

```powershell
& $python -B -X utf8 .\backend\tools\import_message.py "$apk" "$server" --with-chart
```

已有 Message SP 谱面时可省略 `--with-chart`，只生成 `Message.くるぶっこちゃん.json`。加上该参数会额外生成或覆盖本地的 `Message.くるぶっこちゃん.SP.pez`，其中包含安装包内的 SP 谱面、音乐和曲绘。后端会向客户端提供这两个文件。曲库中已有同 ID 的 Message 且缺少 SP 时，前端会在 Others 下补充该谱面。原曲库文件保持不变。

只有 **SP Lv.?** 显示特效开关。该曲使用 17 条非空轨道，光带的两段加权曲线在导入时采样为线性小段。启用特效后游玩画面使用黑底，114.538 秒后可检查粒子和光带，134 秒附近检查万花筒。粒子运动和背景合成为近似实现。

## 转换原理

### 时间轴来自 Prefab

`timeline()` 拆分 Unity YAML 文档，读取包含 `vignetteRadius` 的 `MonoBehaviour`，将每条非空动画轨道转换为 `[谱面秒数, 数值, 缓动编号]`。例如ハテ的镜头轨道会得到以下数据片段。

```json
{
  "bindings": { "convergence": "conv", "backgroundMask": "bgAlpha" },
  "tracks": {
    "conv": [[98.8, 0, 0], [104.38, -8, 0]],
    "bgAlpha": [[98.8, 0, 0], [104.38, 0.8, 0]]
  }
}
```

`bindings` 左侧是渲染器参数名，右侧是 Prefab 轨道名。同名时可以省略映射。这里 `conv` 保留负值，镜头处理步骤在上传 Uniform 时再乘以 0.01。将所有轨道归一化到 0 至 1 会破坏镜头、泛光和切割效果。

关键帧时间必须严格递增。目前支持 `separated = 0` 和缓动编号 0 至 14。每段使用起始关键帧的缓动，时间超出轨道范围时保持首值或尾值。空轨道会被跳过。遇到分离关键帧或自定义 AnimationCurve，需要扩展转换和采样逻辑。

### 着色器和纹理来自 APK

`resources()` 通过 UnityPy 读取 `assets/bin/Data/globalgamemanagers` 中的 ResourceManager，根据歌曲前缀和 `Settings` 后缀查找资源，再沿外部文件引用和对象 ID 定位依赖。当前实现依赖已验证版本的二进制布局。

- **着色器**。从 LZ4 压缩的子程序数据中取出 GLES 3 顶点和片元程序，拆分阶段并关闭显式 Uniform 位置宏。每组可以有多个变体。前端按需要选择变体，在浏览器中编译和链接。
- **材质参数**。按序列化顺序读取参数，保存为数组。各下标的含义由对应处理步骤解释。新增效果时要核对字段类型、布局和单位，尤其是整数、开关和资源引用。
- **纹理**。将像素字节编码为 Base64。包内不含 PNG 文件头，前端需要知道尺寸、通道数和层数。普通二维纹理会翻转纵向，纹理数组按已验证的原始布局读取。

| 纹理键 | 像素布局 | 用途 |
| --- | --- | --- |
| `Glitch4in1` | 512 × 512 RGB | 故障干扰 |
| `wire` | 1024 × 1024 × 11 层 R8 | 动态噪声数组 |
| `GlitchMap` | 1024 × 1024 R8 | 故障遮罩 |
| `DisplaceMap` | 512 × 512 R8 | 放射线位移 |
| `grid` | 256 × 256 RGB | 独立网格材质 |

两张单通道贴图必须取原图红通道。按亮度转灰度会改变采样值，可能让放射线几乎消失。网格来自独立 UI 材质，导入器会额外查找其 Shader、纹理和缩放参数。

### 控制器决定效果顺序

Prefab 保存的是序列化数据。控制器还决定何时启用效果、如何绑定轨道、按什么顺序处理画面。控制逻辑由导入器配置和前端处理步骤共同实现，Message 的配置见 [import_message.py](../backend/tools/import_message.py)。转换时无需运行游戏脚本。

| 曲目 | `passes` 执行顺序 |
| --- | --- |
| Message SP | `glitch` → `exposure_saturate_contrast` → `lightband` → `bloom` → `vignetteplus` → `lensdistortion` |
| ハテ | `glitch` → `rgbshift` → `vignetteplus` → `lensdistortion` → `exposure_saturate_contrast` |
| Desultory Signals | `grid` → `rgbshift` → `glitch` → `glitchdog` → `lensdistortion` → `bloom` → `dimensionslash` → `vignetteplus` |

前端先合成游戏场景和噪域，再按顺序执行启用的处理步骤。相邻的后处理交替读写两个 GPU 帧缓冲区。ハテ的黑幕在绘制音符前单独处理，暗角需要的噪点则通过额外的纹理生成步骤提供。

## 本地包字段

| 字段 | 含义 |
| --- | --- |
| `version`、`songId` | 本地包版本为 `2`，歌曲 ID 必须匹配文件名和曲库索引 |
| `start`、`passes`、`bindings` | 特效开始秒数、执行顺序、参数到轨道的映射。前端接受 1 至 16 个已支持的处理步骤 |
| `tracks` | 轨道名到关键帧数组的映射 |
| `shaders` | 每个效果对应一组或多组 `[顶点源码, 片元源码]` |
| `settings`、`textures` | 各效果的参数数组和按名称索引的 Base64 像素数据 |
| `cuts` | 无切割时为 `[]`。使用 `dimensionslash` 时提供 5 组事件，每个事件包含 `time`、`pos`、`lineDir`、`slashDir` |
| `freeze` | 可选。控制噪声移动、演化、位移和网格缩放的停止时间 |
| `endTime` | ハテ导出的结束时间。当前前端没有用这个字段控制结算 |

后端的 `effects/*.effects.json` 是版本 1 的兼容包，使用预设效果和归一化轨道。版本 2 本地包放在 `local-effects/*.json`。两者可以共用同一个歌曲 ID。没有 WebGL 2 时，只有自行安装了 v1 兼容包的歌曲才能使用兼容效果。

### 单曲画面设置

版本 2 的本地包可在顶层添加 `scene`。以下是 Message SP 的设置。

```json
{
  "scene": {
    "showIllustration": false,
    "blockArea": { "style": "inherit", "opacity": 1 }
  }
}
```

- `showIllustration` 默认为 `true`。设为 `false` 时从进场开始使用黑底，选歌和结算仍保留曲绘。另有 `bindings.backgroundMask` 控制叠加的黑幕，`hideBackground` 指定隐藏曲绘的时间。单独改回 `true` 时这两项仍生效。
- `blockArea.style` 默认为 `inherit`，沿用玩家的减弱噪域设置。`reduced` 可以让当前特效包单独使用简化色块。
- `blockArea.opacity` 的范围为 0 到 1，默认 1。设为 0 会隐藏噪域及其触摸反馈，判定仍然生效。完整噪域采样当前场景，随后与音符一起经过特效包的后处理。

关闭特效或切换到未配置的曲目后，以上设置不再生效。修改本地 JSON 后需刷新网页，重新导入会覆盖手动修改。

## 如何适配新曲

1. **核对歌曲 ID 和控制器。** 从曲库索引确认 `songId`。检查 Prefab 中的组件、Settings 引用和时间轴，结合控制器的初始化与逐帧更新逻辑，记录执行顺序、单位换算、开关条件和额外 UI 图层。仅凭资源名称无法确定哪些效果实际启用。
2. **添加导入配置。** 在 [build_effects.py](../backend/tools/build_effects.py) 的 `BUILDERS` 注册构建函数。对于与ハテ使用同类资源的歌曲，在 [import_effects.py](../backend/tools/import_effects.py) 的 `PROFILES` 中增加一项。键由文件名去掉扩展名、转小写、移除末尾的 `leveleffects` 得到。配置包含 `songId`、`start`、`passes` 和 `bindings`。核对 APK 的资源前缀是否也符合这个规则。
3. **核对时间轴解析。** 目前 `timeline()` 用 `vignetteRadius` 定位组件，并依据 `endTime` 或 `freezeTime` 与五组切割事件读取附加字段。新曲结构不同时应添加对应解析分支。缺少这些字段时，仅修改 `PROFILES` 无法完成转换。
4. **核对资源解析。** 确认每个处理步骤的 Shader 变体、Settings 布局、纹理名称和通道。当前网格提取逻辑专用于 Desultory Signals。其他网格材质需要单独核对。
5. **复用或扩展渲染器。** 已有步骤的参数含义相同时可直接复用。新效果需要在 [LocalEffects.ts](../frontend/src/render/LocalEffects.ts) 注册必需轨道，补充纹理上传、Uniform 绑定和绘制逻辑。遇到新的背景或 HUD 行为，还需检查 [GameRenderer.ts](../frontend/src/render/GameRenderer.ts)。
6. **回归验证。** 选择效果出现前、峰值、结束后的相同谱面时间对比画面。再测试暂停回退、重开、切换歌曲和关闭特效。检查浏览器控制台是否出现编译失败、缺少纹理或 WebGL 错误。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| `Expected the directory containing PhiDuo.exe` | 使用专用脚本时，输出参数传入 EXE 所在目录。检查 Debug、Release 和发布目录是否混用 |
| `KeyError` 或 `StopIteration` | 检查 Prefab 文件名、配置键、YAML 组件和关键字段，确认导出器保留了脚本数据 |
| `Unsupported animation` | 检查报错轨道的时间顺序、`separated` 和缓动类型 |
| `Missing GLES3 program` 或 `Incomplete assets` | 确认 APK 版本、图形后端、资源引用及纹理布局与导入器匹配 |
| 选歌页没有特效选项 | 核对正在运行的 EXE 路径、索引接口、歌曲 ID 和 WebGL 2 支持。后端只发现目录顶层非空且不超过 32 MiB 的 JSON，跳过重解析点 |
| 勾选后画面没有变化 | 刷新页面，检查资源请求和控制台。核对包内版本、歌曲 ID、开始时间及 Shader 编译结果。旧版缺少 `passes` 或 `bindings` 的本地包需要重新导入 |

**资源管理**　请使用有权使用的输入文件。后端允许能访问该服务的设备下载本地包，浏览器会编译其中的 GLSL。请在可信网络使用，只将准备提供给客户端的特效包放入该目录。仓库会忽略 `local-effects`，制作发布包时仍需检查打包范围。

## 章节特效初版

使用上述依赖和 Android 161 安装包，在仓库根目录执行以下命令，一次生成 DESTRUCTION 3,2,1、Luminescence 和 Distorted Fate 的本地包。

```powershell
& $python -B -X utf8 .\backend\tools\import_chapter.py "$apk" "$server"
```

DF 在 125.2 至 150 秒间用 COUNTDOWN 替换连击显示。DF 和 321 使用 FrameBase 菱格、Edge2 和 Edge2_Blured 纹理。更新转换器后请重新导入本地包，以生成 chapteredge 通道和 321 结尾事件。

321 在预制体的 endTime 处冻结谱面，使用 Web Audio 以 0.75 倍速连续重复预解码片段，并继续更新故障画面。按录像约 2.85 秒后显示浏览器弹窗，确认后进入结算。按钮文字由浏览器决定。

Luminescence 的烟花使用按谱面时间求值的粒子轨迹，不显示剧情文字。泛光、粒子轨迹和音频重复节奏均为近似效果。

## 通过 JSON 添加自定义渲染通道

[可直接导入的示例](example.effects.json) 会在第 1 至 5 秒叠加渐入渐出的暖色。将 `songId` 改成曲库索引中的实际键，在后端执行 `effect add "D:/Music/My Effects/example.effects.json"`。刷新页面，选择歌曲并勾选特殊效果。要替换同版本的包，使用 `effect add --replace "D:/Music/My Effects/example.effects.json"`。v2 文件限制为 32 MiB，后端检查包结构，实际着色器由客户端 WebGL 2 编译。只导入可信来源的着色器。

v2 沿用 `start`、`tracks`、`bindings`、`shaders`、`textures`、`settings` 和 `cuts`，未用的对象填 `{}`，未用的 cuts 填 `[]`。新增两个可选对象。

- `customPasses` 以通道名为键。把通道名放进 `passes`，可以与内置通道交错、重复使用，总计最多 16 步。名字不能与内置通道、noise 或 kaleido 冲突。
- `textureSpecs` 以纹理名为键，像素从同名 `textures` 的 Base64 解码。使用紧密排列的 8 位像素，首行对应 UV 的底部。指定 `width`、`height`、`channels`（1、3 或 4）。`filter` 支持 linear（默认）或 nearest，`wrap` 支持 clamp（默认）或 repeat。

| 通道字段 | 含义 |
|---|---|
| shader、variant | 选取 `shaders[shader][variant]` 中的一对顶点和片元源码。默认同名和第 0 个变体。多个通道可以共用同一个程序源码。 |
| from、until、enabled | 谱面秒数区间，包含起点，不含终点。enabled 为 0 时跳过，默认开启。 |
| samplers | 将 sampler2D 名映射到纹理名，`$scene` 表示上一步的输出。`_MainTex` 默认绑定到 `$scene`。 |
| uniforms | 支持 float、int、bool、浮点及整数向量、mat4 和上述类型的数组。向量和矩阵按分量展开，矩阵使用列主序。 |
| viewport | 左下角 x、y、宽、高四个标量，单位为当前画面宽高的比例，默认全屏。区域外保留上一通道输出。 |
| blend | replace（默认）、alpha、add（按源 Alpha 加色）、screen（滤色）。 |

标量可以是数字、轨道名、内置值，或 `{"source":"amount","scale":0.5,"bias":0.1}`。先采样再乘 scale 并加 bias。内置值有 `$clock`（谱面秒数）、`$time`（含结尾动画时间）、`$width`、`$height`、`$aspect`。轨道使用严格递增的三元组 `[秒数, 数值, 缓动编号]`，首尾以外保持端点值。未手动绑定的 vec4 `_Time` 自动获取 Unity 格式的时间。

自定义 GLSL ES 3.00 按原文编译。全屏三角形提供 `in_POSITION0` 和 `in_TEXCOORD0`，均可声明为 vec2。片元着色器需要自行输出正确的 Alpha。自定义通道支持全屏和矩形区域的后处理，尚不包含任意网格、跨帧反馈或新游戏事件的解释器。

启动开发服务器后，在 frontend 执行 `node scripts/check-configured-pass.mjs`，使用已安装的 Edge 检查示例的时间插值、纹理、混合及局部绘制。

## 事件特效包

在仓库根目录执行 `& $python -X utf8 .\backend\tools\build_effects.py "$apk" "$server" --only Retribution Qzk`，生成以下两个独立 v2 包。转换器以 Android 161 的资源名和时序为准。

- Retribution.nmyKryexe 用一个包提供毁灭线（FirstPhase）和重生线（SecondPhase）。判定计数影响生命值、颜色及锁定闪光，重开重置。不修改曲库解锁状态。
- QZKagoRequiem 按动画片段里的精灵索引与黑白渐变时间切换画面。为满足包大小限制，七张图使用 1280×720 RGB。

Retribution 两个阶段的 HP 归零时立即停止判定，音乐在 1 秒内淡出，死亡演出持续 1.5 秒后直接结算。未接入剧情或存档解锁。
