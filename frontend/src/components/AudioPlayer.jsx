import { useRef } from 'react'

/**
 * Native audio player. Recordings made with MediaRecorder (webm) carry no duration, so the
 * player would show "0:00 / 0:00" and can't seek; jumping to the end once makes the browser
 * work out the real length.
 */
export default function AudioPlayer({ src, dark = false, className = '' }) {
  const fixing = useRef(false)
  const onLoaded = (e) => {
    const a = e.currentTarget
    if (a.duration === Infinity || Number.isNaN(a.duration)) {
      fixing.current = true
      a.currentTime = 1e101
    }
  }
  const onDuration = (e) => {
    const a = e.currentTarget
    if (fixing.current && Number.isFinite(a.duration)) {
      fixing.current = false
      a.currentTime = 0
    }
  }
  return (
    <audio
      key={src}
      src={src}
      controls
      preload="metadata"
      onLoadedMetadata={onLoaded}
      onDurationChange={onDuration}
      className={`w-full ${className}`}
      style={{ colorScheme: dark ? 'dark' : 'light' }}
    />
  )
}
