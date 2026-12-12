/**
 * 全局行为参数。所有长度都是逻辑画布像素的“比例”，
 * 与 simulator-technical-summary.md §3.1/§12 的约定一致。
 */

export const DEFAULT_DIFFICULTY = 'SP'
export const DEFAULT_DIFFICULTY_LEVEL = '?'
export const DEFAULT_DIFFICULTY_LABEL = `${DEFAULT_DIFFICULTY} Lv.${DEFAULT_DIFFICULTY_LEVEL}`

export const LAYOUT = {
  /**
   * 逻辑画布最大宽高比。
   * 比 16:9 更宽的屏幕会被夹到 16:9，并在左右补边（居中显示）；
   * 16:9 及更窄（含真机 3:2）则满屏铺开。
   */
  maxAspect: 16 / 9,
  /** 线单位 L = H / 18.75 */
  lineUnitDivisor: 18.75,
  /** 音符横向单位：1 positionX = (9 / 160) W */
  noteXUnit: 9 / 160,
  /** 纵向单位：速度为 1 时每秒滚动 0.6 H */
  scrollUnit: 0.6,
  /** 谱面滚动位置接近零时的舍入容差。 */
  floorPositionEpsilon: 0.001,
  /** 判定半宽，单位为谱面 positionX */
  clickRadius: 1.9,
  swipeRadius: 2.1,
  /** Note width, normalized at a 3:2 viewport. */
  noteSize: 0.197 / 1.5,
  /** 判定线绘制长度：5.76 H（远长于画面，保证任意角度都盖满） */
  lineLength: 5.76,
  /** 判定线宽度：0.0075 H */
  lineThickness: 0.0075,
  /** 打击特效与粒子每个素材像素对应的画布宽度比例。 */
  hitFxUnit: 6 / 8080,
} as const

export const TIMING = {
  /** 判定线进场时长，结束后立即开始播放。 */
  intro: 0.67,
  /** 曲终后上下 HUD 滑出的时长。 */
  outroHud: 0.52,
  /** 曲终到成绩面板开始入场的总时长。 */
  outro: 3.45,
  /** 未判定音符越过判定线后的淡出时长 */
  passedFade: 0.18,
  /** 判定窗口（秒） */
  perfect: 0.08,
  good: 0.18,
  badEarly: 0.22,
  drag: 0.1,
  flick: 0.14,
  lockLead: 0.005,
  matchGap: 0.01,
  holdTailGrace: 0.22,
  holdReleaseGrace: 3 / 60,
  holdLateMiss: 0.25,
  /** Tap 判 Bad 后：位置定格、暗红显示并在这段时间内线性淡出 */
  badDuration: 0.5,
  /** 打击特效总时长 */
  hitFxDuration: 0.5,
  /** 暂停恢复：谱面与音乐先回退这么多秒 */
  resumeRewind: 3.0,
  /** 暂停恢复：回退后显示倒计时秒数 */
  resumeCountdown: 3.0,
  /** 倒计时前这段时间把音乐音量从 0 渐入到 100% */
  resumeFadeIn: 2.0,
} as const

export const SCORE = {
  /** 分数权重：90% 判定 + 10% 最大连击 */
  judgeWeight: 0.9,
  comboWeight: 0.1,
  /** Good 的判定价值（0.9 × 0.65 = 0.585） */
  goodValue: 0.65,
} as const
