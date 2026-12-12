# Phi Duo 本地曲库服务

从仓库根目录运行 `dotnet run --project backend`。服务监听 `0.0.0.0:19831`，本机访问 `http://localhost:19831`，其他设备使用运行后端的电脑的局域网 IPv4 地址。另开终端，在 `frontend` 运行 `pnpm dev`，Vite 会把浏览器的 `/chart` 请求转发给后端。

后端默认读取可执行文件旁的 `chart-library.local.json`，可在控制台用 `import` 创建。开发时也可通过 `dotnet run --project backend -- --library-config <配置文件的绝对路径>` 显式使用源码目录的本地配置。配置中的相对路径以配置文件所在目录为准。

未配置曲包时，网页曲库为空。后端启动时会在后台扫描缺少索引的曲包，第一次读取该曲包索引的请求会等扫描完成。程序首次自动索引时，会在可执行文件旁创建 `chart-indexes` 缓存目录。更换谱面文件后，可以执行 `index phigros` 主动重建。临时导入由前端处理。

## 控制台曲包管理

- `list` 查看已配置的曲包和目录。
- `import my-pack "D:/Music/My Pack"` 将本地目录加到曲库。目录已有 `index.json` 时沿用该索引，否则尝试递归扫描 PEZ。目录路径写进本地 JSON，谱面文件仍从原目录读取。
- `index my-pack` 重新扫描 PEZ，更新程序运行时的索引缓存。刷新网页即可使用。
- `open` 用默认浏览器打开 `http://localhost:19831/`。
- `help` 查看命令，`exit` 关闭后端。

## 由后端直接提供网页

在 `frontend` 运行 `pnpm build:backend`，生成的网页会写入 `backend/wwwroot`。该命令会跳过 `frontend/public/chart`，因此曲库请求仍由后端接口处理。运行或重启后端后，直接打开 `http://localhost:19831/` 即可游玩，这种方式无需启动 Vite。

## 独立特效包

将 `*.effects.json` 放在可执行文件同级的 `effects` 文件夹，刷新谱面库即可。源码中的 `backend/effects` 会在构建和发布时复制到输出目录。后端通过 `GET /chart/effect_packs.json` 返回这些文件的数据，跳过符号链接和超过 1 MiB 的文件。无需修改 PEZ 或重新索引曲库。

```json
{
  "version": 1,
  "songId": "DesultorySignals.technoplanet",
  "tracks": {
    "vignette": [[0, 0, 3], [2, 0.6], [4, 0]]
  }
}
```

- `songId` 为索引中 `songs` 的键，所有难度共享一份文件。使用 WebGL 的浏览器可在选歌确认页勾选「启用特殊效果」，重开沿用本局选择。
- 轨道使用按时间严格递增的 `[谱面秒数, 强度, 可选缓动编号]`。强度范围为 0 到 1，缓动编号沿用噪域的 0 到 14，默认线性。每条轨道最多 8192 个关键帧，在首尾关键帧以外自动关闭。
- 可用轨道包括暗角 `vignette`、色差 `rgbShift`、故障干扰 `glitch`、畸变 `distortion`、网格 `grid`、切割 `slash`、泛光 `bloom`、放射线 `rays` 和高对比爆亮 `burst`。前端只读取这些参数，不执行外部脚本。
- 随附的 Desultory Signals 测试包根据 [AT 演示视频](https://www.bilibili.com/video/BV1pNyAzkEed/) 和谱面时间近似编排。

### 本地着色器特效

输入文件的准备方法、转换原理、新曲适配和排错见[谱面特效转换指南](../docs/level-effects.md)。

仅在可信局域网使用。后端会向能访问服务的设备提供包含 GLSL 和纹理的本地包，浏览器会编译其中的着色器。请只导入可信且有权使用的资源，不要将生成的包放进公开发布物。

从仓库根目录运行以下 PowerShell 命令。将示例中的输入文件改为自己的 Unity YAML Prefab 和 Android 安装包。最后一个参数是已有的 PhiDuo.exe 所在目录。

```powershell
python -m pip install UnityPy==1.10.18 PyYAML==6.0.2 lz4==3.1.10
python backend/tools/import_effects.py DesultorySignalsLevelEffects.prefab game.apk backend/bin/Debug/net10.0
python backend/tools/import_effects.py HateLevelEffects.prefab game.apk backend/bin/Debug/net10.0
```

另有 [Message SP 专用导入器](../docs/level-effects.md#message-sp-的独立导入方式)，可直接从 APK 读取预制体，特效仅对 SP Lv.? 开放。

上述 YAML 导入器支持 Android 161 版的 Desultory Signals 和ハテ，无需导出的 C# 文件。生成文件位于可执行文件旁的 `local-effects/<songId>.json`，不随构建复制。旧版本地包需要重新导入。后端自动发现这个目录下的 JSON 文件，以文件名匹配谱面索引中的歌曲 ID。该目录只应保存要提供给客户端的特效包。

刷新网页，选择任意难度并勾选「启用特殊效果」。首次开始时按需加载。启用后隐藏游玩 HUD，左上角暂停区域仍可用。更新包后请刷新页面。没有 WebGL 2 时，Desultory Signals 使用兼容包，ハテ不显示特效选项。

本地包的 `passes` 数组决定渲染顺序，`bindings` 将渲染器参数名映射到谱面轨道名，同名轨道默认直接使用。可通过 `backgroundMask` 指定黑幕轨道。`start` 指定开始时间，`freeze` 可选。新曲可复用前端已经支持的处理步骤。新类型的 Shader 仍需要适配其纹理和 Uniform。泛光预处理采用近似实现。
