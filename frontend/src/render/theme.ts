export const COLORS = {
  bgTop: '#171b33',
  bgBottom: '#06060c',
  bgGlow: 'rgba(96, 132, 255, 0.18)',
  /** 判定线 / 打击特效三档颜色（与真机一致，Perfec 与 AP、Good 与 FC 同色） */
  lineNormal: '#ffffff',
  lineFc: '#a2eeff',
  lineAp: '#feffa9',
  hud: 'rgba(255, 255, 255, 0.94)',
  hudDim: 'rgba(255, 255, 255, 0.55)',
  hudFaint: 'rgba(255, 255, 255, 0.28)',
  progressTrack: 'rgba(255, 255, 255, 0.16)',
  progressFill: 'rgba(255, 255, 255, 0.86)',
  /** 打击特效 / 粒子颜色（参考实现：Perfect 暖金、Good 淡蓝，比判定线颜色浅） */
  fxPerfect: '#ffeca0',
  fxGood: '#b4e1ff',
  /** Tap 判 Bad 后的暗红色 */
  badNote: '#6c4343',
} as const

/**
 * 画布内统一字体：Phigros 字体（素材里的 Source Han Sans 子集）优先，
 * 没加载完时退回系统字体。
 */
export const FONT_FAMILY = 'PhiDuo'
export const FONT_STACK = `"${FONT_FAMILY}", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`
