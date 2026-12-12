/** 仅在前台游玩期间保持屏幕唤醒，不阻塞游戏启动。 */
export class ScreenAwake {
  private active = false
  private lock: WakeLockSentinel | null = null
  private pending = false
  private video?: HTMLVideoElement
  private readonly stage: HTMLElement

  constructor(stage: HTMLElement) {
    this.stage = stage
    document.addEventListener('visibilitychange', () => this.sync())
    window.addEventListener('pagehide', () => this.setActive(false))
  }

  setActive(active: boolean): void {
    this.active = active
    this.sync()
  }

  private sync(): void {
    if (!this.active || document.hidden) {
      this.video?.pause()
      const lock = this.lock
      this.lock = null
      if (lock) void lock.release().catch(() => {})
      return
    }
    if (this.lock || this.pending) return
    if (navigator.wakeLock?.request) {
      this.pending = true
      void navigator.wakeLock.request('screen').then(lock => {
        if (!this.active || document.hidden) return lock.release()
        this.lock = lock
        lock.addEventListener('release', () => {
          if (this.lock === lock) this.lock = null
        }, { once: true })
      }).catch(() => {
        // 省电策略或权限限制可能拒绝请求，不影响游玩。
      }).finally(() => { this.pending = false })
      return
    }

    // 局域网 HTTP 通常没有 Wake Lock API。部分移动浏览器在内联视频播放时保持亮屏。
    if (!this.video) {
      const video = document.createElement('video')
      video.src = new URL('./screen-awake.mp4', import.meta.url).href
      video.muted = true
      video.loop = true
      video.playsInline = true
      video.disablePictureInPicture = true
      video.disableRemotePlayback = true
      video.setAttribute('aria-hidden', 'true')
      video.className = 'stage__wake-video'
      this.stage.prepend(video)
      this.video = video
    }
    if (this.video.paused) void this.video.play().catch(() => {})
  }
}
