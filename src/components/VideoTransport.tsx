import type { KeyMove } from './MotionTimeline'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { strings } from '../i18n'
import { ContextMenu } from './ContextMenu'
import { TrimTrack } from './TrimTimeline'
import { audioSize, type Bounds } from '../geometry'
import { gain } from '../audioFade'
import { canvasCache, type CanvasScene } from '../canvasCache'
import { PlaybackTimeline } from './PlaybackTimeline'
import { CanvasTimeline, type TimelineRow } from './CanvasTimeline'
import type { TrackSelection, TrimRange } from '../types'
import { StartButton, VideoPlaybackButton } from './VideoPlaybackButton'
import { clearFrame, clipEnd, clipOffset, clipRange, exposure, frameIndex, inRange, readFrames, seekFrame, syncMute, type CacheRange, type VideoFrames } from '../videoFrames'

type PlaybackRun = {
  videos: HTMLMediaElement[]
  leader?: HTMLMediaElement
  end: number
  clock?: { time: number; at: number }
  frame?: number
}

function runTime(run: PlaybackRun) {
  return run.clock ? run.clock.time + (performance.now() - run.clock.at) / 1000
    : run.leader ? run.leader.currentTime - clipOffset(run.leader) : undefined
}

function seek(video: HTMLMediaElement, time: number, tolerance = 0.01, offset = clipOffset(video)) {
  const stamp = Math.max(0, time + offset)
  const target = Number.isFinite(video.duration) ? Math.min(stamp, video.duration) : stamp
  if (Math.abs(video.currentTime - target) > tolerance && !video.error) video.currentTime = target
}

function pauseRun(run: PlaybackRun) {
  if (run.frame !== undefined) cancelAnimationFrame(run.frame)
  for (const video of run.videos) video.pause()
}

function showMedia(videos: HTMLMediaElement[], time: number, draft?: { id: string; range: TrimRange }) {
  for (const video of videos) {
    const layer = video.parentElement
    const range = draft && draft.id === layer?.dataset.layerId ? draft.range : clipRange(video)
    const active = inRange(range, time)
    video.toggleAttribute('data-outside-trim', !active)
    syncMute(video)
    if (video instanceof HTMLAudioElement) {
      const fade = video.dataset
      const volume = gain(time, range?.[0] ?? 0, range?.[1] ?? clipEnd(video), [Number(fade.fadeIn ?? 0), Number(fade.fadeOut ?? 0)])
      if (volume !== video.volume) video.volume = volume
    }
  }
}

export type TransportArea = { width: number; height: number; obstacles?: Bounds[] }

type TrimEdit = { id: string; range: TrimRange; offset: number }

type Cut = [id: string, range: TrimRange | null, offset: number | null, hidden: boolean]

function timelineFrames(clips: VideoFrames[], duration: number, cuts: Cut[]) {
  if (!clips.length || !duration) return []
  const byId = new Map(cuts.map(([id, range, offset, hidden]) => [id, { range, offset: offset ?? 0, hidden }]))
  const entries = clips.flatMap(({ video, times }) => {
    const cut = byId.get(video.parentElement?.dataset.layerId ?? '')
    if (cut?.hidden) return []
    return [{ times, cut, end: Math.min(video.duration - (cut?.offset ?? 0), cut?.range?.[1] ?? Infinity) }]
  })
  if (!entries.length) return []
  const primary = entries.reduce((best, clip) => clip.end > best.end ? clip : best)
  const stamps = [0]
  for (const clip of entries) {
    if (clip.cut?.range) stamps.push(...clip.cut.range)
    const offset = clip.cut?.offset ?? 0
    if (clip === primary) stamps.push(...clip.times.map((time) => time - offset))
  }
  return [...new Set(stamps)].filter((time) => time >= 0 && time < duration).sort((a, b) => a - b)
}

type Props = {
  ownerId: string
  standalone?: boolean
  effect?: import('../types').RetouchEffect
  box: { left: number; top: number; width: number; height: number }
  mediaKey: string
  clips: { id: string; name: string; src?: string; audio?: boolean; hidden?: boolean; range?: TrimRange; offset?: number }[]
  onActivate: (id: string) => void
  onTrim: (id: string, range: TrimRange | undefined, offset: number, changes?: KeyMove[]) => void
  area: TransportArea
  selected: boolean
  shortcut: boolean
  scene?: CanvasScene
  mediaUrls?: Record<string, string>
  previewEnabled: boolean
  warm: boolean
  onPlayback?: (id: string, active: boolean) => void
  onFrame?: (time: number, frames: number[], seek: (time: number) => void) => void
  editor?: {
    host: HTMLDivElement
    name: string
    rows: TimelineRow[]
    onVisibility: (id: string, visible: boolean) => void
    onMute: (id: string, muted: boolean) => void
    onRename: (id: string, value: string) => void
    onOrder: (ids: string[]) => void
    onRows: (ids: string[]) => void
    onSelect: (hits: TrackSelection, additive: boolean) => void
  }
}

export function VideoTransport({ ownerId, standalone = false, effect, box, mediaKey, clips, onActivate, onTrim, area, selected, shortcut, scene, mediaUrls, previewEnabled, warm, editor, onFrame, onPlayback }: Props) {
  const controls = useRef<HTMLDivElement>(null)
  const audio = standalone && clips[0]?.audio ? clips[0].src : undefined
  const audioOnly = clips.every(clip => clip.audio || clip.hidden)
  const current = useRef<PlaybackRun | null>(null)
  const playhead = useRef(0)
  const [scrub, setScrub] = useState<{ resume: boolean } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [trim, setTrim] = useState<TrimEdit | null>(null)
  const [compactTrim, setCompactTrim] = useState<string>()
  const trimRef = useRef<TrimEdit | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const [playing, setPlaying] = useState(false)
  const [lengths, setLengths] = useState<Record<string, number>>({})
  let videoEnd = 0
  let audioEnd = 0
  for (const { id, range, offset, audio, hidden } of clips) {
    const end = Math.min((lengths[id] ?? 0) - (offset ?? 0), range?.[1] ?? Infinity)
    if (hidden) continue
    if (!audio) videoEnd = Math.max(videoEnd, end)
    else audioEnd = Math.max(audioEnd, end)
  }
  const duration = Math.max(videoEnd, audioEnd)
  const cutKey = JSON.stringify(clips.flatMap(({ id, range, offset, hidden }) =>
    range || hidden ? [[id, range, offset, Boolean(hidden)]] : []))
  const [time, setTime] = useState(0)
  const [frames, setFrames] = useState<VideoFrames[]>([])
  const frameTimes = useMemo(() => Object.fromEntries(frames.flatMap(({ video, times }) => {
    const id = video.parentElement?.dataset.layerId
    return id ? [[id, [...new Set([0, ...times, video.duration])]]] : []
  })), [frames])
  const times = useMemo(() => timelineFrames(frames, duration, JSON.parse(cutKey)), [cutKey, duration, frames])
  const jump = useRef(seekTo)
  jump.current = seekTo
  useLayoutEffect(() => {
    onFrame?.(time, times, (stamp) => jump.current(stamp))
  }, [onFrame, time, times])
  const [cached, setCached] = useState<CacheRange[]>([])
  const [indexing, setIndexing] = useState(false)
  const [frameError, setFrameError] = useState(false)
  const [preparing, setPreparing] = useState(false)
  useLayoutEffect(() => {
    if (standalone || !(playing || preparing || scrub)) return
    onPlayback?.(ownerId, true)
    return () => onPlayback?.(ownerId, false)
  }, [standalone, ownerId, playing, preparing, scrub, onPlayback])
  const [reviewing, setReviewing] = useState(false)
  const [cacheVersion, setCacheVersion] = useState(0)
  const pixels = useRef<ReturnType<typeof canvasCache> | null>(null)
  const visible = useRef<ReturnType<typeof canvasCache> | null>(null)
  const pendingPlay = useRef<object | null>(null)
  const nativeSeek = useRef<number | undefined>(undefined)
  const frameRequest = useRef<Promise<VideoFrames[]> | null>(null)
  const frameSteps = useRef<(-1 | 1)[]>([])

  const getMedia = useCallback(() => {
    const root = controls.current?.closest('.viewport')
    const id = CSS.escape(ownerId)
    const selector = standalone
      ? `[data-layer-id="${id}"]`
      : `.frame-anchor[data-id="${id}"] .frame-content [data-layer-id]`
    return Array.from(root?.querySelectorAll<HTMLMediaElement>(`${selector} > video.layer-media, ${selector} > audio`) ?? [])
      .filter((video) => !video.error)
  }, [ownerId, standalone])

  const loadFrames = useCallback(() => {
    if (frameRequest.current) return frameRequest.current
    const videos = getMedia().filter((media): media is HTMLVideoElement => media instanceof HTMLVideoElement)
    if (!videos.length) return null
    setFrameError(false)
    setIndexing(true)
    const request = Promise.all(videos.map(readFrames))
    frameRequest.current = request
    void request.then((clips) => {
      if (frameRequest.current !== request) return
      setFrames(clips)
      setIndexing(false)
    }, (error) => {
      if (frameRequest.current !== request) return
      frameRequest.current = null
      frameSteps.current = []
      pendingPlay.current = null
      setPreparing(false)
      setCached([])
      setIndexing(false)
      setFrameError(true)
      console.warn('Could not read video frames', error)
    })
    return request
  }, [getMedia])

  useLayoutEffect(() => {
    const videos = getMedia()
    const updateDuration = () => setLengths(Object.fromEntries(videos.flatMap((video) => {
      const id = video.parentElement?.dataset.layerId
      return id && Number.isFinite(video.duration) ? [[id, video.duration]] : []
    })))
    for (const video of videos) video.addEventListener('durationchange', updateDuration)
    updateDuration()
    playhead.current = standalone && videos[0] ? Math.max(0, videos[0].currentTime - clipOffset(videos[0])) : 0
    setTime(playhead.current)
    setPlaying(false)
    setFrames([])
    setCached([])
    setIndexing(false)
    setFrameError(false)
    setPreparing(false)
    setReviewing(false)
    setScrub(null)
    setMenu(null)
    setTrim(null)
    trimRef.current = null
    setCompactTrim(undefined)
    return () => {
      for (const video of videos) {
        video.removeEventListener('durationchange', updateDuration)
        clearFrame(video)
      }
      if (current.current) pauseRun(current.current)
      current.current = null
      frameRequest.current = null
      frameSteps.current = []
      pendingPlay.current = null
      window.clearTimeout(nativeSeek.current)
    }
  }, [mediaKey, getMedia, standalone])

  useLayoutEffect(() => {
    const stamp = current.current ? runTime(current.current) : undefined
    showMedia(getMedia(), stamp ?? playhead.current, trimRef.current ?? undefined)
  }, [clips, getMedia])

  useEffect(() => {
    if (warm && duration) loadFrames()
  }, [warm, duration, mediaKey, loadFrames])

  useEffect(() => {
    if (!selected) setReviewing(false)
  }, [selected])

  const editorOpen = Boolean(editor)
  useEffect(() => {
    if (!editorOpen && !compactTrim && trimRef.current) endTrim(false)
  }, [editorOpen, compactTrim])
  const usePixels = !audioOnly && !trim && previewEnabled && (warm || playing || preparing || reviewing)
  useLayoutEffect(() => {
    setCached([])
    if (!times.length) return
    const primary = frames.find(clip => !clip.video.parentElement?.hidden)
    if (!primary) return
    const root = controls.current?.closest('.viewport')
    const preview = standalone
      ? primary.video.parentElement?.querySelector<HTMLCanvasElement>('.video-preview')
      : root?.querySelector<HTMLCanvasElement>(`.frame-anchor[data-id="${CSS.escape(ownerId)}"] .frame-preview`)
    if (!preview) return
    const { videoWidth: width, videoHeight: height } = primary.video
    const bounds = { id: ownerId, name: '', x: 0, y: 0, width, height }
    const source: CanvasScene | undefined = standalone ? {
      canvas: bounds, layers: [{ ...bounds, canvasId: null, kind: 'video', blendMode: 'normal', retouch: effect, videoRange: clips[0]?.range, videoOffset: clips[0]?.offset }], transparent: true,
    } : scene
    if (!source) return
    setFrameError(false)
    const cache = canvasCache(source, preview, frames, times, duration, mediaUrls ?? {}, setCached, (error) => {
      pixels.current = null
      visible.current = null
      pendingPlay.current = null
      setPreparing(false)
      setCached([])
      setFrameError(true)
      if (current.current) pauseRun(current.current)
      current.current = null
      setPlaying(false)
      console.warn('Could not render canvas frames', error)
    })
    pixels.current = cache
    return () => {
      pixels.current = null
      visible.current = null
      cache.dispose()
    }
  }, [cacheVersion, cutKey, duration, effect, frames, mediaUrls, ownerId, scene, standalone, times])

  useLayoutEffect(() => {
    const cache = pixels.current
    if (!cache || !usePixels) return
    visible.current = cache
    cache.request(playhead.current, Boolean(current.current))
    return () => {
      if (visible.current !== cache) return
      visible.current = null
      cache.suspend()
    }
  }, [cacheVersion, duration, effect, frames, mediaUrls, scene, times, usePixels])

  function finish(run: PlaybackRun) {
    current.current = null
    pauseRun(run)
    playhead.current = Math.min(run.end, runTime(run) ?? playhead.current)
    const stamp = Math.min(playhead.current, run.end - 0.00001)
    for (const video of run.videos) seek(video, stamp)
    showMedia(run.videos, stamp)
    setTime(playhead.current)
    visible.current?.request(playhead.current)
    setPlaying(false)
  }

  const start = useCallback((restartAtEnd: boolean) => {
    window.clearTimeout(nativeSeek.current)
    frameSteps.current = []
    const videos = getMedia().filter(media => !media.parentElement?.hidden)
    if (!videos.length) return

    const end = Math.max(0, ...videos.map(clipEnd).filter(Number.isFinite))
    if (restartAtEnd && playhead.current >= end - 0.01) playhead.current = 0
    const fromCache = Boolean(visible.current)
    const playable = videos.filter(video => {
      if (playhead.current >= clipEnd(video)) return false
      if (!fromCache || video instanceof HTMLAudioElement) return true
      return !video.hasAttribute('data-video-muted') && frames.some(clip => clip.video === video && clip.hasAudio)
    })

    const delayed = playable.filter((video) => playhead.current + clipOffset(video) < 0)
    const ready = playable.filter((video) => !delayed.includes(video))
    const run: PlaybackRun = { videos, end }
    showMedia(videos, playhead.current)
    current.current = run
    setPlaying(true)
    setTime(playhead.current)
    for (const video of playable) {
      clearFrame(video)
      seek(video, playhead.current, 0)
    }
    void Promise.allSettled(ready.map((video) => video.play())).then((results) => {
      if (current.current !== run) return
      const started = ready.filter((_, index) => results[index].status === 'fulfilled')
      const leader = started.find(video => video instanceof HTMLAudioElement && clipEnd(video) >= end - 0.001)
        ?? started.find(video => clipEnd(video) >= end - 0.001)
      if (!leader && ready.length && !started.length && !delayed.length) {
        finish(run)
        return
      }
      run.leader = leader
      if (!leader) run.clock = { time: playhead.current, at: performance.now() }

      const sync = () => {
        if (current.current !== run) return
        const now = runTime(run) ?? run.end
        if ((!run.clock && (leader?.ended || leader?.paused)) || now >= run.end) {
          finish(run)
          return
        }
        for (let index = delayed.length - 1; index >= 0; index--) {
          const video = delayed[index]
          if (now + clipOffset(video) < 0) continue
          delayed.splice(index, 1)
          if (now >= clipEnd(video)) continue
          seek(video, now, 0)
          void video.play().then(() => {
            if (current.current === run) started.push(video)
            else if (!current.current) video.pause()
          }, (error) => console.warn('Could not play delayed video', error))
        }
        showMedia(videos, now)
        for (const video of started) {
          if (video === leader || video.paused || video.seeking) continue
          // Let short clips hold their last frame as the canvas timeline continues.
          if (now >= clipEnd(video)) {
            video.pause()
            if (!clipRange(video)) seek(video, video.duration)
          } else if (!fromCache && video instanceof HTMLVideoElement && video.muted) {
            seek(video, now, 0.08)
          }
        }
        visible.current?.request(now, true)
        setTime((previous) => Math.abs(previous - now) >= 1 / 30 ? now : previous)
        run.frame = requestAnimationFrame(sync)
      }
      sync()
    })
  }, [frames, getMedia])

  useEffect(() => {
    const job = pendingPlay.current
    const cache = visible.current
    if (!preparing || !job || !cache) return
    let cancelled = false
    void cache.ready(playhead.current, true).then((ready) => {
      if (cancelled || pendingPlay.current !== job) return
      pendingPlay.current = null
      setPreparing(false)
      if (ready) start(false)
    })
    return () => { cancelled = true }
  }, [cacheVersion, preparing, frames, mediaUrls, scene, start, duration, usePixels])

  function reviewCanvas() {
    setReviewing(true)
    if (frameError && frameRequest.current && !pixels.current) {
      setCacheVersion((version) => version + 1)
    }
  }

  function showFrame(clips: VideoFrames[], times: number[], index: number) {
    const stamp = times[Math.max(0, index)]
    playhead.current = stamp
    const media = getMedia()
    showMedia(media, stamp)
    for (const element of media) if (element instanceof HTMLAudioElement) seek(element, stamp, 0)
    window.clearTimeout(nativeSeek.current)
    const cache = visible.current
    if (cache) {
      void cache.ready(stamp).then((ready) => {
        if (!ready || pixels.current !== cache || current.current || playhead.current !== stamp) return
        nativeSeek.current = window.setTimeout(() => {
          if (pixels.current === cache && !current.current && playhead.current === stamp) {
            for (const clip of clips) seekFrame(clip, stamp)
          }
        }, 120)
      })
    } else {
      for (const clip of clips) seekFrame(clip, stamp)
    }
    setTime(stamp)
  }

  function seekTo(time: number, snap = false) {
    window.clearTimeout(nativeSeek.current)
    pendingPlay.current = null
    setPreparing(false)
    if (!audioOnly && (scene || standalone)) {
      reviewCanvas()
      loadFrames()
    }
    frameSteps.current = []
    const run = current.current
    if (run) finish(run)
    if (snap && !run && time < videoEnd && times.length) {
      showFrame(frames, times, frameIndex(times, time))
      return
    }
    playhead.current = time
    const videos = getMedia()
    const stamp = Math.min(time, Math.max(0, duration - 0.00001))
    showMedia(videos, stamp)
    for (const video of videos) {
      clearFrame(video)
      seek(video, stamp, 0)
    }
    visible.current?.request(time)
    setTime(time)
    if (run) start(false)
  }

  function applySteps(clips: VideoFrames[], steps: (-1 | 1)[]) {
    const sequence = times.length ? times : timelineFrames(clips, duration, JSON.parse(cutKey))
    if (!sequence.length) return
    let index = frameIndex(sequence, playhead.current)
    for (const step of steps) index = Math.max(0, Math.min(sequence.length - 1, index + step))
    showFrame(clips, sequence, index)
  }

  function stepFrame(direction: -1 | 1) {
    const atLastFrame = times.length && playhead.current >= times.at(-1)!
    if (audioOnly || (audioEnd > videoEnd && (playhead.current >= videoEnd || (direction > 0 && atLastFrame)))) {
      seekTo(Math.max(0, Math.min(duration, playhead.current + direction)))
      return
    }
    pendingPlay.current = null
    setPreparing(false)
    if (scene || standalone) reviewCanvas()
    if (current.current) finish(current.current)
    if (frames.length) {
      applySteps(frames, [direction])
      return
    }
    const request = loadFrames()
    if (!request) return
    const steps = frameSteps.current
    steps.push(direction)
    if (steps.length !== 1) return
    void request.then((clips) => {
      if (frameRequest.current !== request || frameSteps.current !== steps) return
      applySteps(clips, steps.splice(0))
    }, () => undefined)
  }

  function startScrub() {
    pendingPlay.current = null
    setPreparing(false)
    frameSteps.current = []
    setScrub({ resume: Boolean(current.current) })
    if (current.current) finish(current.current)
  }

  function endScrub() {
    setScrub(null)
    if (scrub?.resume) start(false)
  }

  function togglePlayback() {
    if (trimRef.current) return
    onActivate(ownerId)
    setCompactTrim(undefined)
    if (pendingPlay.current) {
      pendingPlay.current = null
      setPreparing(false)
      return
    }
    const run = current.current
    if (run) {
      finish(run)
      if (playhead.current < videoEnd && times.length) showFrame(frames, times, frameIndex(times, playhead.current))
    } else if (!audioOnly && (scene || standalone) && previewEnabled && duration) {
      if (playhead.current >= duration - 0.01) playhead.current = 0
      reviewCanvas()
      pendingPlay.current = {}
      setPreparing(true)
      loadFrames()
    } else {
      start(true)
    }
  }

  const play = useRef(togglePlayback)
  play.current = togglePlayback
  useEffect(() => {
    if (!shortcut) return
    let pending = false
    function press(event: KeyboardEvent) {
      if (event.code !== 'Space' || event.defaultPrevented || event.isComposing ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable ||
        target.closest('input:not([type="range"]), textarea, select, .blend-menu, .picker'))) return
      if (event.repeat) return
      if (editorOpen) {
        event.preventDefault()
        play.current()
      } else {
        pending = true
      }
    }
    function cancel() {
      pending = false
    }
    function release(event: KeyboardEvent) {
      if (event.code !== 'Space' || !pending) return
      pending = false
      play.current()
    }
    document.addEventListener('keydown', press)
    document.addEventListener('keyup', release)
    window.addEventListener('pointerdown', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      document.removeEventListener('keydown', press)
      document.removeEventListener('keyup', release)
      window.removeEventListener('pointerdown', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  }, [editorOpen, shortcut])

  function shiftClip(id: string, delta: number, changes: KeyMove[]) {
    if (Math.abs(delta) < 0.000001) return
    const clip = clips.find((item) => item.id === id)
    if (!clip) return
    const [start, end] = clip.range ?? [0, lengths[id]]
    if (current.current) finish(current.current)
    onTrim(id, [start + delta, end + delta], (clip.offset ?? 0) - delta, changes)
  }

  function startTrim(id: string) {
    const length = lengths[id]
    if (!length || trimRef.current) return
    window.clearTimeout(nativeSeek.current)
    onActivate(ownerId)
    if (current.current) finish(current.current)
    pendingPlay.current = null
    setPreparing(false)
    loadFrames()
    const clip = clips.find((clip) => clip.id === id)
    const next = { id, range: clip?.range ?? [0, length] as TrimRange, offset: clip?.offset ?? 0 }
    trimRef.current = next
    setTrim(next)
  }

  function endTrim(commit: boolean) {
    const draft = trimRef.current
    if (!draft) return
    trimRef.current = null
    setTrim(null)
    if (commit) {
      const [start, end] = draft.range
      onTrim(draft.id, !draft.offset && start === 0 && end === lengths[draft.id] ? undefined : draft.range, draft.offset)
    }
  }

  function previewTrim(draft: TrimEdit, stamp: number) {
    trimRef.current = draft
    setTrim(draft)
    const videos = getMedia()
    showMedia(videos, stamp, draft)
    for (const video of videos) {
      clearFrame(video)
      seek(video, stamp, 0, video.parentElement?.dataset.layerId === draft.id ? draft.offset : clipOffset(video))
    }
  }

  function editTrim(id: string, range: TrimRange, edge: 0 | 1, commit: boolean) {
    startTrim(id)
    const working = trimRef.current
    if (working?.id !== id) return
    const all = frameTimes[id] ?? []
    const last = all[frameIndex(all, range[1] + working.offset - 0.000002)]
    const stamp = edge === 0 ? range[0] : Math.max(range[0], last === undefined ? range[1] - 0.00001 : last - working.offset)
    previewTrim({ ...working, range }, stamp)
    if (commit) endTrim(true)
  }

  function slipClip(id: string, offset: number) {
    const working = trimRef.current
    if (working?.id !== id) return
    const [start, end] = working.range
    const next = Math.max(-start, Math.min(lengths[id] - end, offset))
    if (Math.abs(next - working.offset) < 0.000001) return
    const time = playhead.current
    const stamp = time >= start && time < end ? time : (start + end) / 2
    previewTrim({ ...working, offset: next }, stamp)
  }

  useLayoutEffect(() => {
    if (trimRef.current || !duration) return
    if (current.current) finish(current.current)
    const stamp = Math.min(playhead.current, duration)
    const sample = Math.min(stamp, Math.max(0, duration - 0.00001))
    const videos = getMedia()
    showMedia(videos, sample)
    for (const video of videos) seek(video, sample, 0)
    playhead.current = stamp
    setTime(stamp)
  }, [cutKey, duration, getMedia, mediaKey, trim?.id])

  const ranges = Object.fromEntries(clips.flatMap(({ id, range }) => range ? [[id, range]] : []))
  const offsets = Object.fromEntries(clips.flatMap(({ id, offset }) => offset ? [[id, offset]] : []))
  if (trim) {
    ranges[trim.id] = trim.range
    offsets[trim.id] = trim.offset
  }
  const trimFrames = (id: string) => {
    const offset = offsets[id] ?? 0
    const duration = lengths[id] - Math.min(0, offset)
    return (frameTimes[id] ?? []).map((time) => time - offset).filter((time) => time >= 0 && time <= duration)
  }
  const frame = !playing && time < videoEnd && times.length ? Math.max(1, frameIndex(times, time) + 1) : undefined
  const { left } = box
  const top = audio ? box.top : box.top + box.height + 6
  const width = audio ? box.width : Math.min(360, Math.max(104, box.width))
  const bottom = top + (audio ? box.height : 22)
  const right = left + width
  const overlaps = area.obstacles?.some((box) => left < box.x + box.width && right > box.x &&
    top < box.y + box.height && bottom > box.y)
  const measured = area.width > 0 && area.height > 0
  const ownerOutside = measured && (left >= area.width || left + box.width <= 0 || box.top >= area.height || box.top + box.height <= 0)
  const outside = measured && (left < 0 || top < 0 || right > area.width || bottom > area.height)
  const docked = !audio && standalone && (selected || Boolean(compactTrim)) && !ownerOutside && (outside || overlaps)
  const style = docked ? undefined : audio ? {
    left, top, height: audioSize.height, '--transport-width': `${audioSize.width}px`,
    transformOrigin: 'top left', transform: `scale(${width / audioSize.width})`,
  } : { left, top, '--transport-width': `${width}px` }

  const buttons = <>
    <StartButton disabled={!duration} onClick={() => { onActivate(ownerId); seekTo(0) }} />
    <VideoPlaybackButton className={standalone ? 'standalone-playback' : 'canvas-playback'} playing={playing || preparing}
      onClick={togglePlayback} />
  </>
  const playback = {
    time, duration, wave: audio, frame, frameCount: times.length || undefined, cached, frameError,
    onStep: (direction: -1 | 1) => { onActivate(ownerId); stepFrame(direction) },
    onSeek: (time: number, exact = false) => { onActivate(ownerId); seekTo(time, !exact) },
    onScrubStart: startScrub, onScrubEnd: endScrub,
  }
  return <>
    <div className={`playback-transport${audio ? ' audio-transport' : ''} ${standalone ? 'standalone-transport' : 'canvas-transport'}${docked ? ' is-docked' : ''}`}
      ref={controls}
      data-owner-id={ownerId}
      inert={Boolean(audio && !selected)}
      data-playhead={time}
      data-exposure={exposure(times, time)}
      hidden={(!audio && editorOpen) || (standalone && (ownerOutside || (!audio && outside && !docked)))}
      data-playing={(playing || preparing) || undefined}
      data-editing={(menu || compactTrim) ? '' : undefined}
      aria-busy={indexing || preparing}
      style={style as CSSProperties}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !compactTrim) return
        event.preventDefault()
        event.stopPropagation()
        endTrim(false)
        setCompactTrim(undefined)
      }}>
      {(!editor || audio) && <>
        {buttons}
        {compactTrim && lengths[compactTrim] ? <TrimTrack duration={lengths[compactTrim]}
          range={ranges[compactTrim] ?? [0, lengths[compactTrim]]} frames={trimFrames(compactTrim)} offset={offsets[compactTrim]}
          onStart={() => startTrim(compactTrim)} onChange={(range, edge, commit) => editTrim(compactTrim, range, edge, commit)}
          onEnd={endTrim} /> : <PlaybackTimeline {...playback} onMenu={standalone && !audio ? (event) => {
          event.preventDefault()
          event.stopPropagation()
          if (duration > 0 && clips.length) setMenu({ x: event.clientX, y: event.clientY })
        } : undefined} />}
      </>}
      {menu && createPortal(<ContextMenu {...menu} onClose={closeMenu} items={clips.filter(clip => !clip.audio).map(({ id, name }) => ({
        id, label: clips.length === 1 ? strings.videoTrim : strings.videoTrim + ' · ' + name, action: () => { closeMenu(); setCompactTrim(id); loadFrames() },
      }))} />, document.body)}
    </div>
    {editor && createPortal(<CanvasTimeline name={editor.name} rows={editor.rows} lengths={lengths}
      controls={buttons} playback={playback} ranges={ranges} offsets={offsets} onSlip={slipClip} onShift={shiftClip}
      frameTimes={Object.fromEntries(editor.rows.map(({ id }) => [id, trimFrames(id)]))}
      onTrimStart={startTrim} onTrim={editTrim} onTrimEnd={endTrim} onOrder={editor.onOrder} onRows={editor.onRows} onSelect={editor.onSelect} onRename={editor.onRename} onVisibility={editor.onVisibility} onMute={editor.onMute} />, editor.host)}
  </>
}
