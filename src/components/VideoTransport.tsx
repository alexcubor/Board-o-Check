import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { PlaybackTimeline } from './PlaybackTimeline'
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

type Props = {
  ownerId: string
  standalone?: boolean
  box: { left: number; top: number; width: number }
  mediaKey: string
}

export function VideoTransport({ ownerId, standalone = false, box, mediaKey }: Props) {
  const controls = useRef<HTMLDivElement>(null)
  const current = useRef<PlaybackRun | null>(null)
  const playhead = useRef(0)
  const scrub = useRef<{ resume: boolean } | null>(null)
  const [playing, setPlaying] = useState(false)
  const [duration, setDuration] = useState(0)
  const [time, setTime] = useState(0)

  function getVideos() {
    const root = controls.current?.parentElement
    const id = CSS.escape(ownerId)
    const selector = standalone
      ? `[data-layer-id="${id}"] > video.layer-media`
      : `.frame-anchor[data-id="${id}"] .frame-content video.layer-media`
    return Array.from(root?.querySelectorAll<HTMLVideoElement>(selector) ?? [])
      .filter((video) => !video.error)
  }

  useLayoutEffect(() => {
    const videos = getVideos()
    const updateDuration = () => setDuration(Math.max(0, ...videos.map((video) =>
      Number.isFinite(video.duration) ? video.duration : 0)))
    for (const video of videos) video.addEventListener('durationchange', updateDuration)
    updateDuration()
    playhead.current = standalone ? videos[0]?.currentTime ?? 0 : 0
    setTime(playhead.current)
    setPlaying(false)
    return () => {
      for (const video of videos) video.removeEventListener('durationchange', updateDuration)
      if (current.current) pauseRun(current.current)
      current.current = null
      scrub.current = null
    }
  }, [mediaKey, ownerId, standalone])

  function finish(run: PlaybackRun) {
    current.current = null
    pauseRun(run)
    playhead.current = run.leader?.currentTime ?? playhead.current
    for (const video of run.videos) seek(video, playhead.current)
    setTime(playhead.current)
    setPlaying(false)
  }

  function start(restartAtEnd: boolean) {
    const videos = getVideos()
    if (!videos.length) return

    if (restartAtEnd && videos.every((video) => playhead.current >= video.duration - 0.01)) playhead.current = 0
    const playable = videos.filter((video) => !Number.isFinite(video.duration) || playhead.current < video.duration)
    if (!playable.length) return

    const run: PlaybackRun = { videos }
    current.current = run
    setPlaying(true)
    setTime(playhead.current)
    for (const video of videos) seek(video, playhead.current)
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
        const now = leader.currentTime
        for (const video of started) {
          if (video === leader || video.seeking) continue
          // Let short clips hold their last frame as the canvas timeline continues.
          if (now >= video.duration) {
            video.pause()
            seek(video, video.duration)
          } else {
            seek(video, now, 0.08)
          }
        }
        setTime((previous) => Math.abs(previous - now) >= 1 / 30 ? now : previous)
        run.frame = requestAnimationFrame(sync)
      }
      sync()
    })
  }

  function seekTo(time: number) {
    const run = current.current
    if (run) finish(run)
    playhead.current = time
    for (const video of getVideos()) seek(video, time, 0)
    setTime(time)
    if (run) start(false)
  }

  function startScrub() {
    scrub.current = { resume: Boolean(current.current) }
    if (current.current) finish(current.current)
  }

  function endScrub() {
    const resume = scrub.current?.resume
    scrub.current = null
    if (resume) start(false)
  }

  return (
    <div className={`playback-transport ${standalone ? 'standalone-transport' : 'canvas-transport'}`} ref={controls}
      style={{ left: box.left, top: box.top, '--transport-width': `${box.width}px` } as CSSProperties}>
      <VideoPlaybackButton className={standalone ? 'standalone-playback' : 'canvas-playback'} playing={playing}
        onClick={() => current.current ? finish(current.current) : start(true)} />
      <PlaybackTimeline time={time} duration={duration} onSeek={seekTo} onScrubStart={startScrub} onScrubEnd={endScrub} />
    </div>
  )
}
