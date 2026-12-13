# Phi Duo

Phi Duo 是音乐游戏《Phigros》的网页模拟器，目前支持官方格式谱面。可以从本地曲库选歌，也可以在网页中临时导入 PEZ，或分别提供谱面、音乐和曲绘。游玩选项包括自动播放、倍速和流速固定，设置中提供判定延迟与谱面延迟校准。

## 环境与资源

- .NET 10 SDK，用于运行 C# 曲库后端。
- Node.js 24 和 pnpm。快速验证脚本使用 Node.js 直接运行 TypeScript 源码。
- 将游玩所需的字体、贴图和音频按[资源清单](frontend/public/assets.md)放入 `frontend/public/assets/`。该目录由 Git 忽略，克隆源码后需要自行准备。

## 启动

在仓库根目录执行：

```powershell
pnpm -C frontend install
pnpm -C frontend build:backend
dotnet run --project backend
```

打开 [http://localhost:19831/](http://localhost:19831/)。同一局域网内的其他设备可以访问运行后端的电脑的 IPv4 地址，端口同为 `19831`。

`build:backend` 将网页生成到 `backend/wwwroot/`，并跳过前端 `public/chart` 下的测试资源。更新前端后，再运行一次该命令即可更新后端提供的网页。

## 配置曲库

首次启动时曲库为空。保持后端运行，在它的控制台输入：

```text
import my-pack "D:/Music/My Pack"
```

路径应指向包含 PEZ 文件的目录。导入会记录目录路径，直接使用目录中的 `index.json`，或者扫描 PEZ 生成索引。刷新网页即可看到导入的曲包。

| 命令 | 用途 |
| --- | --- |
| `help` | 查看命令 |
| `list` | 查看曲包及其本地路径 |
| `import <ID> <目录>` | 注册本地曲包目录 |
| `effect add [--replace] <JSON或ZIP路径>` | 导入单个 JSON 或 ZIP 内各级目录的所有有效特效包，加 `--replace` 更新已有包 |
| `index <ID>` | 重新扫描曲包并生成索引 |
| `open` | 用默认浏览器打开 Phi Duo |
| `exit` | 停止后端 |

也可以在可执行文件旁创建 `chart-library.local.json`，格式为 `{"packDirectories":{"my-pack":"D:/Music/My Pack"}}`。后端启动后会为缺少索引的已配置曲包自动建索引。本地配置和索引缓存均由各自的运行环境管理。网页临时导入的文件只用于当前页面会话。

## 前端开发

保持后端运行，在另一个终端执行：

```powershell
pnpm -C frontend dev
```

打开 [http://localhost:5173/](http://localhost:5173/)。Vite 会将 `/chart` 请求代理到本机的 `19831`。

```powershell
pnpm -C frontend typecheck
pnpm -C frontend verify:fast
```

快速验证读取 `frontend/tests/` 中的演示与测试谱面。更多后端配置见[后端说明](backend/README.md)。

## 本地特效包

项目不分发游戏特效包。使用 Python 3.11 和 Android 161 版 APK 或解包目录，可通过 [build_effects.py](backend/tools/build_effects.py) 生成全部 8 首已适配歌曲的特效包。详见[资源准备、生成与导入步骤](docs/level-effects.md)。

## 项目声明

本项目为非官方玩家项目，与南京鸽游网络有限公司及《Phigros》官方不存在授权、合作或运营关系。
