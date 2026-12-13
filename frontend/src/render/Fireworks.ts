type Ctx = CanvasRenderingContext2D

// Small reusable light textures avoid per-spark blur passes and gradient allocation.
function light(color: string) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const ctx = canvas.getContext('2d')!
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, color)
  g.addColorStop(.45, color + '65')
  g.addColorStop(1, color + '00')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 128, 128)
  return canvas
}

function random(i: number) {
  const f = Math.sin(i * 71.417) * 43758.5453
  return f - Math.floor(f)
}

export class Fireworks {
  private warm = light('#fff2b4')
  private cool = light('#bfffff')
  private sparks = Array.from({ length: 50 }, (_, j) => {
    const angle = j * 2.39996
    const speed = .5 + .5 * random(j + 1)
    return { x: speed * Math.cos(angle), y: speed * Math.sin(angle),
      life: 2.5 + random(j + 51), power: .2 + .8 * random(j + 101) ** 3 }
  })

  draw(ctx: Ctx, w: number, h: number, t: number, start: number, explosion: number, stop: number) {
    if (t < start || t >= stop) return
    const fade = Math.min(1, (stop - t) / 2)
    ctx.save()
    ctx.scale(h, h)
    ctx.globalCompositeOperation = 'lighter'
    const width = w / h
    // Launching squares and offscreen bursts are independent emitters.
    const elapsed = t - start
    for (let i = Math.max(0, Math.ceil((elapsed - 5) * 2)); i <= elapsed * 2; i++) {
      const age = elapsed - i / 2
      const x = width * random(i + 201)
      const y = 1.04 - age * (.45 + .22 * random(i + 301))
      const size = .012 + .026 * random(i + 401)
      if (y < -.5) continue
      const cool = i % 3 !== 0
      ctx.fillStyle = cool ? '#caffff' : '#ffe6bd'
      ctx.globalAlpha = fade * .65
      ctx.drawImage(this.warm, x - .005, y, .01, .42)
      for (let j = 1; j <= age * 5 && j <= 14; j++) {
        const lag = j * .2
        const dx = (random(i * 53 + j) - .5) * lag * .19
        ctx.globalAlpha = fade * (1 - j / 15)
        ctx.fillRect(x + dx, y + lag * .23 + lag * lag * .049, .005, .005)
      }
      ctx.globalAlpha = fade * .75
      ctx.drawImage(cool ? this.cool : this.warm, x - size*2, y - size*2, size*4, size*4)
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(age * 2.7 + i)
      ctx.globalAlpha = fade
      ctx.fillRect(-size/2, -size/2, size, size)
      ctx.restore()
    }

    const since = t - explosion
    for (let i = Math.max(0, Math.ceil((since - 3.5)*1.5)); i <= since*1.5; i++) {
      const age = since - i / 1.5
      const x = width * random(i + 501), y = -.035 - random(i + 601)*.16
      const angle = i * 1.71, c = Math.cos(angle), s = Math.sin(angle)
      ctx.globalAlpha = fade * .73 * Math.exp(-age * 1.85)
      ctx.drawImage(i % 4 ? this.warm : this.cool, x-.8, y-.8, 1.6, 1.6)
      ctx.fillStyle = '#fff2bd'
      for (const spark of this.sparks) {
        const vx = spark.x*c - spark.y*s, vy = spark.y*c + spark.x*s
        if (vy < -.08 || age >= spark.life) continue
        const tail = Math.max(0, age - 1)
        const px = x + age*vx, py = y + age*(vy + age*.049)
        const tx = x + tail*vx, ty = y + tail*(vy + tail*.049)
        if (py < 0 || ty > 1 || Math.max(px,tx)<0 || Math.min(px,tx)>width) continue
        const alpha = fade * spark.power * (1 - age/spark.life)
        const dx = px-tx, dy = py-ty
        ctx.save()
        // Stretch a single soft sprite along the trail instead of stroking 14 paths.
        ctx.transform(dy,-dx,dx,dy,tx,ty)
        const r = .003 + spark.power*.01
        ctx.globalAlpha = alpha
        ctx.drawImage(this.warm,-r,0,2*r,1)
        ctx.beginPath()
        ctx.moveTo(-r*.22,.05)
        ctx.lineTo(r*.22,.05)
        ctx.lineTo(0,1)
        ctx.fill()
        ctx.restore()
        ctx.globalAlpha = alpha
        ctx.fillRect(px,py,.004,.004)
        for (let k = 1; k < 9; k++) {
          const u = age - k * .055
          if (u < 0) break
          ctx.fillRect(x + vx*u,y + u*(vy + .049*u),.0016,.0016)
        }
      }
    }
    ctx.restore()
  }
}
