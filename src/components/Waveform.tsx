import { useEffect, useRef } from 'react'
import { openClip } from '../videoFrames'

async function peaks(url: string, signal: AbortSignal, count: number) {
  const { AudioBufferSink } = await import('mediabunny')
  const input = await openClip(url, signal)
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track) throw new Error('Missing audio track')
    const duration = await track.computeDuration()
    const low = new Float32Array(count)
    const high = new Float32Array(low.length)
    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
      signal.throwIfAborted()
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const samples = buffer.getChannelData(channel)
        for (let i = 0; i < samples.length; i++) {
          const index = Math.floor((timestamp + i / buffer.sampleRate) / duration * low.length)
          if (index < 0 || index >= low.length) continue
          low[index] = Math.min(low[index], samples[i])
          high[index] = Math.max(high[index], samples[i])
        }
      }
    }
    return { low, high }
  } finally {
    input.dispose()
  }
}

export function Waveform({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const element = canvas.current!
    const context = element.getContext('2d')!
    const playback = element.parentElement?.classList.contains('playback-track')
    let values: Awaited<ReturnType<typeof peaks>> | undefined

    function draw() {
      if (!values) return
      const ratio = window.devicePixelRatio
      const width = Math.min(values.low.length, Math.max(1, Math.round(element.clientWidth * ratio)))
      const height = Math.max(1, Math.round(element.clientHeight * ratio))
      element.width = width
      element.height = height
      context.fillStyle = getComputedStyle(element).color
      const center = height / 2
      const top = new Float32Array(width)
      const bottom = new Float32Array(width)
      for (let x = 0; x < width; x++) {
        const start = Math.floor(x * values.low.length / width)
        const end = Math.floor((x + 1) * values.low.length / width)
        for (let j = start; j < Math.max(start + 1, end); j++) {
          top[x] = Math.max(top[x], values.high[j])
          bottom[x] = Math.max(bottom[x], -values.low[j])
        }
      }

      const amplitude = (value: number) => Math.min(1, value) ** 0.7 * (center - 2 * ratio)
      const points: string[] = []
      const edge = (x: number, value: number, direction: number) => {
        const size = 0.5 + amplitude(value)
        context.lineTo(x, center + size * direction)
        if (!playback) return
        const y = center + Math.max(5 * ratio, size) * direction
        points.push(`${x / ratio}px ${y / ratio}px`)
      }
      context.beginPath()
      context.moveTo(0, center - 0.5)
      edge(0, top[0], -1)
      for (let x = 0; x < width; x++) edge(x + 0.5, top[x], -1)
      edge(width, top[width - 1], -1)
      edge(width, bottom[width - 1], 1)
      for (let x = width - 1; x >= 0; x--) edge(x + 0.5, bottom[x], 1)
      edge(0, bottom[0], 1)
      if (playback) {
        element.parentElement!.style.setProperty('--wave-hit', `polygon(${points.join(',')})`)
      }
      context.closePath()
      context.fill()
    }

    const observer = new ResizeObserver(draw)
    observer.observe(element)
    void peaks(url, signal, playback ? 2048 : 16384).then(result => {
      if (signal.aborted) return
      values = result
      draw()
    }).catch(error => {
      if (!signal.aborted) console.warn('Could not decode audio waveform', error)
    })
    return () => {
      controller.abort()
      observer.disconnect()
    }
  }, [url])
  return <canvas className="audio-wave" ref={canvas} aria-hidden="true" />
}
