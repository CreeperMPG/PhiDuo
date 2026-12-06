# PhiDuo

A [Phigros](https://www.pigeon-games.com/) simulator, built with [Vite](https://vite.dev/) + TypeScript.
当前进度：**谱面自动播放（Autoplay）已经跑通**，可以载入 Phigros 官方 `.json` 谱面并以全 Perfect 演示。

## Getting started

```bash
pnpm install
pnpm dev              # 开发服务器（HMR），曲库需要 backend 服务
pnpm typecheck        # 类型检查
pnpm build            # 类型检查 + 生产构建到 dist/
pnpm preview          # 预览生产构建
pnpm demo:chart       # 重新生成 tests/demo 中的演示谱
pnpm verify:autoplay  # 无头浏览器跑一遍自动演示并截图到 artifacts/
```

`verify:autoplay` 依赖本机安装的 Edge / Chrome（默认找 Edge，可在脚本里改路径），
跑完会检查结算文本是否为 `Perfect N / Good 0 / Bad 0` 并输出 `artifacts/*.png`。

## 使用方式

1. 打开页面 → 「载入谱面」选择一个 Phigros `.json`（formatVersion 1–3），或点「示例谱面」；
2. 点「开始」自动演示；
3. 「重开」重新播一遍，「退出」回到待机画面。

## 架构

分层严格对应 `simulator-technical-summary.md`：逻辑与绘制分离，画布坐标全部是逻辑像素。

```
src/
  core/                 纯逻辑，不碰 DOM / Canvas
    constants.ts        行为参数（时间窗、单位换算、分数权重）
    types.ts            Chart / ChartNote / ChartLine
    track.ts            事件轨道：线性插值（位姿/透明度）与滚动位置积分（速度）
    phigros.ts          Phigros .json 解析 → Chart（拍→秒、floorPosition 积分、多押标记）
    scene.ts            每帧把谱面钟换算成判定线位姿与音符位置/透明度
    judge.ts            判定样本 → 判定结果（Drag → Flick → Tap/Hold）
    stats.ts            连击 / 计数 / 分数 / 准确率 / Rank
  render/               表现层，只读场景状态
    CanvasStage.ts      独立封装的画布舞台（DPR / ≤16:9 逻辑画布 / 居中合成 / 坐标换算）
    assets.ts           贴图加载
    GameRenderer.ts     判定线 / 音符 / 打击特效 / HUD / 结算
    theme.ts            配色与字体
  game/
    Player.ts           主循环：时间推进 → 场景求值 → 判定 → 绘制
  audio/
    sfx.ts              打击音效（WebAudio，失败静默降级）
  main.ts               UI 外壳：载入谱面 / 开始 / 重开 / 退出
```

### 画布封装（`CanvasStage`）

`CanvasStage` 不认识谱面，只负责：

- 维护设备像素 → 逻辑画布的换算：`H = 位图高`，`W = min(位图宽, H × 16/9)`，超宽屏水平留边；
- 提供一块**逻辑画布**给渲染器，所有游戏坐标都以它为基准；
- 每帧把逻辑画布 1:1 合成到屏幕画布；
- `toLogical(clientX, clientY)` 供后续手动游玩做指针换算。

换渲染器或换游戏都可以直接复用；`onResize` 回调用于让上层重建缓存。

### 数值约定

下表是**用真机 AUTOPLAY 录像逐帧标定**过的（1620×1080 录屏，误差 ≤2px）：

| 量 | 约定 | 依据 |
| --- | --- | --- |
| 逻辑画布 | 满屏，不裁 16:9 | 录像 3:2 是满屏渲染 |
| 线单位 `L` | `H / 18.75` | |
| 音符横向单位 | `1 positionX = 9/160 W` | 相邻音符间距实测 91.7px（W=1620） |
| 音符尺寸 | 贴图宽 `0.197 H` | 实测 213px / 1080 |
| 纵向滚动 | 速度 1 时 `0.6 H / 秒` | 相邻音符 Δy=400px = 0.6×1080×2.05×0.3s |
| 判定半宽 | `0.118125 W` | |
| 判定窗 | 正中 ±40ms，Perfect ±80ms，Good ±160ms，以外 Bad | |
| 判定线长度 | `5.76 H` | 真机参数 |
| 判定线宽度 | `0.0075 H` | 真机参数 |

### 表现层注意点（录像核对过的）

- **判定线透明 ≠ 音符透明**：`judgeLineDisappearEvents` 只让线消失，线上的音符照常下落显示。
  早期版本把 line.alpha 也乘到音符上，导致“某些判定线的音符整段消失”。
- **打击特效不跟随判定线旋转**：真机的 hit_fx 永远是屏幕对齐的，只有音符本身随线倾斜。
- **打击音效只在真正击中（Perfect / Good）时播放**，Bad / Miss 静音；Hold 尾判只是结算，不补音。
- **Hold 过线后仍按判定线速度下落**（不是按 1× 时间下落）。按时间算会让头部停得偏近，
  长条看起来偏长；且尾判提前 0.2s 就隐藏会“突然消失”。现在尾巴缩到 0 才结算。
- **打击粒子**：每次命中喷 8 个（Perfect）/ 6 个（Good）**正放**小方块，随机方向飞出 0.14–0.31 个画面高度，尺寸先增后减、透明度线性衰减，颜色与特效同色。
- **颜色**：判定线 `#ffffff` / FC `#a2eeff` / AP `#feffa9`；打击特效 Good 用 `#a2eeff`、Perfect 用 `#feffa9`。
### 谱面格式

两种时间写法都支持，解析时统一换算成 **1/32 拍（tick）**，再 `× 1.875 / bpm` 得到秒：

- **官方谱面**：`time` / `startTime` 直接是数字，单位就是 1/32 拍；
- **自制谱面**：`time` 是 `[整数拍, 分子, 分母]` 数组，`ticksOf()` 里先换算成拍再 ×32。

两个容易踩的坑（都用录像验证过）：

1. **音符的 `speed` 字段不能当速度倍率用**。实测 68 个非 1 值里有 63 个正好等于同一时刻的判定线速度，
   是导出器写进去的；真机按 1 处理。按 2.05 处理会让音符离判定线远一倍。
2. **Hold 的长度要按线速积分**：`(F_tail − F_head) × 0.6H`，不是 `0.6H × 时长`。
   变速时两者差一倍（实测 398px vs 194px）。

### 自动演示

自动演示不跳过判定，而是每帧为临近音符**合成输入样本**（Tap / Contact / Move），
走与手动游玩完全相同的判定路径，因此评级恒为 Perfect（见技术总结 §8.9）。

### 素材

`素材/` 是原始素材，运行时实际加载的是拷贝到 `public/assets/` 的那一份：

- `notes/{tap,drag,flick}.png` 与 `_mh`（双押高亮版）
- `notes/hold_{head,body,end}.png` 与 `hold_{head,body}_mh.png`
- `fx/hit_fx.png`：5×6 = 30 帧打击特效序列图
- `sfx/{tap_and_hold,drag,flick}.ogg`

Hold 的绘制顺序是 **head → body → end**，body 按「实际长度 − 头半高 − 尾半高」拉伸，
并按判定线所在平面裁剪（头部越过判定线后被裁掉）。

`_mh` 贴图带外扩留白（实体只占宽度 92.8%），加载时量出不透明区域占比 `bodyRatioX`，
绘制时按 `1/bodyRatioX` 放大，保证普通版和高亮版实体一样大。

### 与参考录像比对

```bash
# 逐帧比对：载入真实谱面 → 冻结到指定谱面钟 → 截图 + 导出场景状态
pnpm compare:real tests/example_chart.json 2 5 12 40 90

# 完整跑一遍真实谱面，检查结算
pnpm verify:real tests/example_chart.json
```

产物在 `artifacts/cmp/`：`sim-<t>.png`（模拟画面）、`state-<t>.json`（判定线/音符坐标）。

## Roadmap

- [x] 谱面加载（官方数字格式 + 自制谱数组格式）
- [x] 判定线位姿 / 音符滚动 / 双押与 Hold 分段贴图
- [x] 自动演示 + 打击特效 + HUD + 结算
- [x] 计分 / 准确率 / Rank
- [x] 与真机录像逐帧标定（音符尺寸/位置/滚动速度/Hold 长度）
- [ ] 手动游玩：指针采样、Flick 手势、Hold 断按、抑制 Bad、多押抢最近
- [ ] 音频播放与谱面偏移
- [ ] 暂停 / 继续 / 跳转
- [ ] 选曲界面与最佳成绩
