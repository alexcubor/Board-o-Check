import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { VideoPlaybackButton } from './VideoPlaybackButton'

type PlaybackRun = {
  videos: HTMLVideoElement[]
  leader?: HTMLVideoElement
  frame?: number
}

function seek(video: HTMLVideoElement, time: number, tolerance = 0.01) {
  const target = Number.isFinite(video.duration) ? Math.min(time, video.duration) : time
  if (Math.abs(video.currentTime - target) > tolerance && !video.error) video.currentTime = target
}

function pauseRun(run: PlaybackRun) {
  if (run.frame !== undefined) cancelAnimationFrame(run.frame)
  for (const video of run.videos) video.pause()
}

export function CanvasPlayback({ mediaKey }: { mediaKey: string }) {
  const current = useRef<PlaybackRun | null>(null)
  const playhead = useRef(0)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    playhead.current = 0
    setPlaying(false)
    return () => {
      if (current.current) pauseRun(current.current)
      current.current = null
    }
  }, [mediaKey])

  function finish(run: PlaybackRun) {
    current.current = null
    pauseRun(run)
    playhead.current = run.leader?.currentTime ?? playhead.current
    for (const video of run.videos) seek(video, playhead.current)
    setPlaying(false)
  }

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    if (current.current) {
      finish(current.current)
      return
    }

    const canvas = event.currentTarget.closest('.frame-anchor')
    const videos = Array.from(canvas?.querySelectorAll<HTMLVideoElement>('.frame-content video.layer-media') ?? [])
      .filter((video) => !video.error)
    if (!videos.length) return

    if (videos.every((video) => playhead.current >= video.duration - 0.01)) playhead.current = 0
    const run: PlaybackRun = { videos }
    current.current = run
    setPlaying(true)

    for (const video of videos) seek(video, playhead.current)
    const playable = videos.filter((video) => !Number.isFinite(video.duration) || playhead.current < video.duration)
    void Promise.allSettled(playable.map((video) => video.play())).then((results) => {
      if (current.current !== run) return
      const started = playable.filter((_, index) => results[index].status === 'fulfilled')
      const leader = started.reduce<HTMLVideoElement | undefined>((longest, video) =>
        !longest || video.duration > longest.duration ? video : longest, undefined)
      if (!leader) {
        finish(run)
        return
      }
      run.leader = leader

      const sync = () => {
        if (current.current !== run) return
        if (leader.ended || leader.paused) {
          finish(run)
          return
        }
        for (const video of started) {
          if (video === leader || video.seeking) continue
          // Let short clips hold their last frame as the canvas timeline continues.
          if (leader.currentTime >= video.duration) {
            video.pause()
            seek(video, video.duration)
          } else {
            seek(video, leader.currentTime, 0.08)
          }
        }
        run.frame = requestAnimationFrame(sync)
      }
      sync()
    })
  }

  return <VideoPlaybackButton className="canvas-playback" playing={playing} onClick={toggle} />
}
