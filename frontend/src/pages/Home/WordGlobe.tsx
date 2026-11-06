import { useEffect, useRef } from 'react'

const vocabulary = ['简历', '面试', '成长', '机会', '求职', '未来', '职业', '目标', '自信', '探索', '实习', '表达', '发展', '潜能', '突破', '选择', '经历', '理想', '向前', '学习', 'AI', 'OFFER', 'CAREER', 'LEARN', 'GROWTH', 'DREAM', 'RESUME', 'INTERVIEW']
const goldenAngle = Math.PI * (3 - Math.sqrt(5))
const points = Array.from({ length: 280 }, (_, index) => {
  const y = 1 - 2 * (index + .5) / 280
  const radius = Math.sqrt(1 - y * y)
  return {
    x: Math.cos(goldenAngle * index) * radius, y, z: Math.sin(goldenAngle * index) * radius,
    word: vocabulary[(index * 13 + Math.floor(index / 9)) % vocabulary.length], size: 10 + (index % 5) * .8,
  }
})

export default function WordGlobe({ className }: { className: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let width = 0, height = 0, ratio = 1, angle = .25, velocity = .17, tilt = -.12
    let lastTime = 0, frame = 0, dragging = false, lastX = 0, lastY = 0, lastPointerTime = 0

    const draw = () => {
      if (!width || !height) return
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, width, height)
      const radius = Math.min(width, height) * .43
      const cos = Math.cos(angle), sin = Math.sin(angle), ct = Math.cos(tilt), st = Math.sin(tilt)
      const projected = points.map(point => {
        const x = point.x * cos - point.z * sin, z = point.x * sin + point.z * cos
        return { ...point, px: x, py: point.y * ct - z * st, depth: point.y * st + z * ct }
      }).sort((a, b) => a.depth - b.depth)
      for (const point of projected) {
        const edge = Math.hypot(point.px, point.py), front = (point.depth + 1) / 2
        const size = Math.max(7, point.size * (radius / 245) * (.74 + front * .52))
        context.globalAlpha = (.18 + front * .6) * (.55 + Math.min(edge, 1) * .45)
        context.fillStyle = front > .58 ? '#506d8b' : '#91a2b1'
        context.font = `${Math.round(size)}px ${/[A-Z]/.test(point.word) ? 'Georgia, serif' : '"Microsoft YaHei", sans-serif'}`
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText(point.word, width / 2 + point.px * radius, height / 2 - point.py * radius)
      }
      context.globalAlpha = 1
    }
    const resize = () => {
      const box = canvas.getBoundingClientRect()
      width = box.width; height = box.height; ratio = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio)
      draw()
    }
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      const delta = lastTime ? Math.min((now - lastTime) / 1000, .05) : 0
      lastTime = now
      if (document.hidden) return
      if (!reducedMotion.matches && !dragging) {
        angle += velocity * delta
        velocity += (.17 - velocity) * (1 - Math.exp(-delta * 1.25))
      }
      if (!reducedMotion.matches || dragging) draw()
    }
    const startDrag = (event: PointerEvent) => {
      dragging = true; lastX = event.clientX; lastY = event.clientY; lastPointerTime = performance.now()
      canvas.setPointerCapture(event.pointerId)
    }
    const drag = (event: PointerEvent) => {
      if (!dragging) return
      const now = performance.now(), dx = event.clientX - lastX, dy = event.clientY - lastY
      const delta = Math.max(16, now - lastPointerTime)
      angle += dx * .009; tilt = Math.max(-.65, Math.min(.65, tilt + dy * .004))
      velocity = Math.max(-2.3, Math.min(2.3, dx / delta * 5))
      lastX = event.clientX; lastY = event.clientY; lastPointerTime = now
      draw()
    }
    const endDrag = () => { dragging = false; if (Math.abs(velocity) < .17) velocity = .17 }
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const direction = event.key === 'ArrowRight' ? 1 : -1
      angle += direction * .2; velocity = direction * .8; draw()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    canvas.addEventListener('pointerdown', startDrag)
    canvas.addEventListener('pointermove', drag)
    canvas.addEventListener('pointerup', endDrag)
    canvas.addEventListener('pointercancel', endDrag)
    canvas.addEventListener('lostpointercapture', endDrag)
    canvas.addEventListener('keydown', keydown)
    reducedMotion.addEventListener('change', draw)
    resize(); frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame); observer.disconnect()
      canvas.removeEventListener('pointerdown', startDrag)
      canvas.removeEventListener('pointermove', drag)
      canvas.removeEventListener('pointerup', endDrag)
      canvas.removeEventListener('pointercancel', endDrag)
      canvas.removeEventListener('lostpointercapture', endDrag)
      canvas.removeEventListener('keydown', keydown)
      reducedMotion.removeEventListener('change', draw)
    }
  }, [])
  return <canvas ref={canvasRef} className={className} tabIndex={0} role="img" aria-label="旋转的文字地球，可用鼠标或手指拖动，也可以使用左右方向键旋转" />
}
