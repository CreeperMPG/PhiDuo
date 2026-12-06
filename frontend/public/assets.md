# Phi Duo 静态资源清单

以下路径相对于 `frontend/public`。部署后，网页通过 `/assets/…` 加载这些文件。

## 音符贴图

| 文件 | 内容 |
| --- | --- |
| `assets/notes/tap.png` | 普通 Tap 音符。延迟校准页也使用这张贴图。 |
| `assets/notes/tap_mh.png` | 同押高亮版 Tap 音符。 |
| `assets/notes/drag.png` | 普通 Drag 音符。 |
| `assets/notes/drag_mh.png` | 同押高亮版 Drag 音符。 |
| `assets/notes/flick.png` | 普通 Flick 音符。 |
| `assets/notes/flick_mh.png` | 同押高亮版 Flick 音符。 |
| `assets/notes/hold_head.png` | 普通 Hold 头部。 |
| `assets/notes/hold_head_mh.png` | 同押高亮版 Hold 头部。 |
| `assets/notes/hold_body.png` | 普通 Hold 条身，绘制时按长度拉伸。 |
| `assets/notes/hold_body_mh.png` | 同押高亮版 Hold 条身。 |
| `assets/notes/hold_end.png` | Hold 尾部，普通和同押版本共用。 |

## 命中特效、噪域与字体

| 文件 | 内容 |
| --- | --- |
| `assets/fx/hit_fx.png` | 命中特效的多帧图集，用于 Perfect 和 Good 的打击动画。 |
| `assets/block-area/BlockNoise1.png` | 噪域位移纹理，为边缘扰动、画面扭曲和颗粒偏移提供采样。 |
| `assets/block-area/FD_Noise_00000.png` | 双通道噪声纹理，用于触摸反馈的颗粒分布。 |
| `assets/block-area/PointNoise.png` | 点状噪声纹理，用于绘制噪域内部的细小颗粒。 |
| `assets/block-area/TouchHover.png` | 触摸反馈遮罩，控制被噪域屏蔽的触点周围的高亮范围。 |
| `assets/fonts/phigros.woff2` | WOFF2 游戏界面字体，用于游玩 HUD、结算等界面文字。 |

## 游玩和校准音频

| 文件 | 内容 |
| --- | --- |
| `assets/sfx/tap_and_hold.ogg` | Tap 和 Hold 头部的打击音效。 |
| `assets/sfx/drag.ogg` | Drag 命中音效。 |
| `assets/sfx/flick.ogg` | Flick 命中音效。 |
| `assets/sfx/pause.ogg` | 暂停游玩时的音效。 |
| `assets/sfx/delay-calibration.wav` | 谱面延迟校准音频，四轮四拍连续拼接，共 8 秒。每轮第三拍为点按目标。 |

## 暂停与游玩界面图标

| 文件 | 内容 |
| --- | --- |
| `assets/ui/back.png` | 返回图标的 PNG 版本。 |
| `assets/ui/back.svg` | 返回图标的矢量版本，用于暂停时返回和结算时退出。 |
| `assets/ui/retry.png` | 重开图标的 PNG 版本。 |
| `assets/ui/retry.svg` | 重开图标的矢量版本，用于暂停和结算界面。 |
| `assets/ui/progress.png` | 游玩进度条贴图，带白色前沿。 |

## 结算评级

| 文件 | 内容 |
| --- | --- |
| `assets/result/ranks/AllPerfect.png` | All Perfect（Φ）评级图。 |
| `assets/result/ranks/FullCombo.png` | Full Combo 评级图。 |
| `assets/result/ranks/V.png` | V 评级图。 |
| `assets/result/ranks/A.png` | A 评级图。 |
| `assets/result/ranks/B.png` | B 评级图。 |
| `assets/result/ranks/C.png` | C 评级图。 |
| `assets/result/ranks/F.png` | F 评级图。 |

## 结算音乐和操作音效

| 文件 | 内容 |
| --- | --- |
| `assets/result/music/EZ.ogg` | EZ 难度的循环结算音乐。 |
| `assets/result/music/HD.ogg` | HD 难度的循环结算音乐。 |
| `assets/result/music/IN.ogg` | IN 难度的循环结算音乐，也是 EZ、HD、IN、AT 之外难度的默认结算音乐。 |
| `assets/result/music/AT.ogg` | AT 难度的循环结算音乐。 |
| `assets/result/sfx/pause-back.ogg` | 暂停界面点击返回按钮时的音效。 |
| `assets/result/sfx/result-action.ogg` | 结算界面点击重开或返回谱面库时的音效。 |
