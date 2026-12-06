/** 通用数学与查找工具 */

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/**
 * 返回最后一个满足 keys[i] <= value 的下标，全部大于 value 时返回 -1。
 * 用于事件轨道查找（轨道按起点升序）。
 */
export function lastIndexAtOrBefore(keys: Float64Array, value: number): number {
  let lo = 0
  let hi = keys.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (keys[mid] <= value) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found
}

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180
}
