import type { SpeedTrack, ValueTrack } from './track.ts'

export type NoteKind = 'tap' | 'drag' | 'hold' | 'flick'

/**
 * 判定等级。
 *
 * - Tap：Perfect / Good / Bad / Miss
 * - Hold：Perfect / Good / Miss（没有 Bad）
 * - Drag / Flick：Perfect / Miss（没有 Good / Bad）
 */
export type JudgeGrade = 'perfect' | 'good' | 'bad' | 'miss'

/** 判定结果的分档（用于计数与 HUD） */
export type JudgeDetail = 'max' | 'perfectEarly' | 'perfectLate' | 'goodEarly' | 'goodLate' | 'badEarly' | 'miss'

/** 与谱面一一对应的不可变音符数据 */
export interface ChartNote {
  /** 全局唯一序号，按时间排序后重新编号 */
  id: number
  kind: NoteKind
  lineIndex: number
  /** true = 判定线上方音符，false = 下方音符 */
  above: boolean
  /** 判定时刻（秒） */
  time: number
  /** Hold 持续时长（秒） */
  holdSeconds: number
  /** 横向坐标（乘以 9/160 W） */
  positionX: number
  /**
   * 该音符的速度倍率。
   * Tap / Drag / Flick 恒为 1；Hold 是官方定义的 η（尾判时刻的速度倍率），
   * 决定长条长度。
   */
  speed: number
  /** 滚动位置 F（速度 1 空间中的秒） */
  floorPosition: number
  /**
   * Hold 的视觉长度（floor 单位）：η × holdSeconds。
   *
   * 注意这里**不是**对判定线速度做积分——官方定义 Hold 长度只取尾判时刻的
   * 速度倍率 η（`d = η · t_H · 1.875 / BPM`），长按期间线速怎么变都不影响；
   * 乘 0.6H 就是长条在屏幕上的真实长度。
   */
  holdFloorLength: number
  /** 同一时刻是否有多个音符（用于 _mh 双押贴图） */
  multi: boolean
}

export interface ChartLine {
  index: number
  bpm: number
  speed: SpeedTrack
  moveX: ValueTrack
  moveY: ValueTrack
  rotate: ValueTrack
  alpha: ValueTrack
}

export interface Chart {
  name: string
  difficulty?: string
  difficultyLabel?: string
  artist?: string
  charter?: string
  illustrator?: string
  /** 谱面偏移（秒） */
  offset: number
  /** 谱面时长（秒），用于进度条与结束判断 */
  duration: number
  lines: ChartLine[]
  /** 按时间升序 */
  notes: ChartNote[]
  totalNotes: number
  blockAreas?: readonly import('./blockArea.ts').BlockArea[]
}
