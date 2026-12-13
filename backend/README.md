# Phi Duo 本地曲库服务

从仓库根目录运行 `dotnet run --project backend`。服务监听 `0.0.0.0:19831`，本机访问 `http://localhost:19831`，其他设备使用运行后端的电脑的局域网 IPv4 地址。另开终端，在 `frontend` 运行 `pnpm dev`，Vite 会把浏览器的 `/chart` 请求转发给后端。

后端默认读取可执行文件旁的 `chart-library.local.json`，可在控制台用 `import` 创建。开发时也可通过 `dotnet run --project backend -- --library-config <配置文件的绝对路径>` 显式使用源码目录的本地配置。配置中的相对路径以配置文件所在目录为准。

未配置曲包时，网页曲库为空。后端启动时会在后台扫描缺少索引的曲包，第一次读取该曲包索引的请求会等扫描完成。程序首次自动索引时，会在可执行文件旁创建 `chart-indexes` 缓存目录。更换谱面文件后，可以执行 `index phigros` 主动重建。临时导入由前端处理。

## 控制台曲包管理

- `list` 查看已配置的曲包和目录。
- `import my-pack "D:/Music/My Pack"` 将本地目录加到曲库。目录已有 `index.json` 时沿用该索引，否则尝试递归扫描 PEZ。目录路径写进本地 JSON，谱面文件仍从原目录读取。
- `index my-pack` 重新扫描 PEZ，更新程序运行时的索引缓存。刷新网页即可使用。
- `effect add "D:/Music/My Effects/song.json"` 导入特效包。v1 存入 `effects`，v2 存入 `local-effects`。同一曲目的两个版本可以共存。更新同版本时使用 `effect add --replace "D:/Music/My Effects/song.json"`。刷新网页生效，原文件保留。
- `effect add "D:/Music/My Effects/pack.zip"` 扫描 ZIP 内所有目录的 JSON，逐个导入有效特效包。无效文件不会中断导入。重复包默认保留首个，使用 `--replace` 时按压缩包顺序覆盖，以最后一个有效包为准。
- `open` 用默认浏览器打开 `http://localhost:19831/`。
- `help` 查看命令，`exit` 关闭后端。

## 由后端直接提供网页

在 `frontend` 运行 `pnpm build:backend`，生成的网页会写入 `backend/wwwroot`。该命令会跳过 `frontend/public/chart`，因此曲库请求仍由后端接口处理。运行或重启后端后，直接打开 `http://localhost:19831/` 即可游玩，这种方式无需启动 Vite。

## 独立特效包

将 `*.effects.json` 放在可执行文件同级的 `effects` 文件夹，刷新谱面库即可。构建和发布不会复制源码目录下的 `effects` 或 `local-effects`。打包前请使用干净的输出目录，以免包含之前导入的文件。后端通过 `GET /chart/effect_packs.json` 返回这些文件的数据，跳过符号链接和超过 1 MiB 的文件。无需修改 PEZ 或重新索引曲库。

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

### 本地着色器特效

Phi Duo 不分发游戏特效包。使用 Python 3.11 和 Android 161 版 APK 或解包目录，可以在本地生成全部 8 个 v2 包。参阅[生成、安装与验证指南](../docs/level-effects.md)。生成工具不要求提前构建后端。

后端读取程序旁的 `local-effects/<songId>.json`。首次游玩时，启用特效的客户端按需下载对应的 JSON，并使用 WebGL 2 编译 GLSL。请仅在可信网络使用有权使用的资源。更新后刷新页面，无需重建曲库索引。
