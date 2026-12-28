// Energy-based voice activity detection (same rules as valu-e-nable's audio/vad.ts).
// Feed it one RMS level every ~20 ms. It first measures the room noise, then:
//   speech start   = level goes above the threshold
//   sustained      = speech has lasted `speechConfirmationDuration` ms (used for barge-in)
//   speech end     = level stayed below the threshold for `silenceDuration` ms

export class VoiceActivityDetector {
  constructor({
    silenceDuration = 700,
    calibrationDuration = 1000,
    speechConfirmationDuration = 150,
    minThreshold = 0.02,
    noiseMultiplier = 4,
    onSpeechStart = () => {},
    onSpeechEnd = () => {},
    onSustainedSpeech = () => {},
    onCalibrationComplete = () => {},
  } = {}) {
    Object.assign(this, { silenceDuration, calibrationDuration, speechConfirmationDuration, minThreshold, noiseMultiplier })
    Object.assign(this, { onSpeechStart, onSpeechEnd, onSustainedSpeech, onCalibrationComplete })
    this.threshold = minThreshold
    this.isCalibrating = true
    this.isSpeaking = false
    this.calibration = []
    this.calibrationStart = performance.now()
    this.speechStart = null
    this.silenceStart = null
    this.sustained = false
    /** when the last utterance really ended (start of the silence, not when it was confirmed) */
    this.lastSpeechEndAt = null
    this.lastSpeechStartAt = null
    this.lastRms = 0
  }

  isSustained() {
    return this.isSpeaking && this.sustained
  }

  /** @param {number} rms 0..1 */
  process(rms, now = performance.now()) {
    this.lastRms = rms
    if (this.isCalibrating) {
      this.calibration.push(rms)
      if (now - this.calibrationStart >= this.calibrationDuration) {
        const noise = this.calibration.reduce((a, b) => a + b, 0) / this.calibration.length
        this.threshold = Math.max(this.minThreshold, noise * this.noiseMultiplier)
        this.isCalibrating = false
        this.onCalibrationComplete(this.threshold)
      }
      return
    }

    if (rms >= this.threshold) {
      this.silenceStart = null
      if (!this.isSpeaking) {
        this.isSpeaking = true
        this.speechStart = now
        this.lastSpeechStartAt = now
        this.sustained = false
        this.onSpeechStart()
      }
      if (!this.sustained && now - this.speechStart >= this.speechConfirmationDuration) {
        this.sustained = true
        this.onSustainedSpeech({ rms, threshold: this.threshold, duration: now - this.speechStart })
      }
      return
    }

    this.speechStart = null
    this.sustained = false
    if (this.isSpeaking) {
      this.silenceStart ??= now
      if (now - this.silenceStart >= this.silenceDuration) {
        this.isSpeaking = false
        this.lastSpeechEndAt = this.silenceStart
        this.silenceStart = null
        this.onSpeechEnd(this.lastSpeechEndAt)
      }
    }
  }
}

/** RMS of an AnalyserNode's current waveform (0..1). */
export function readRms(analyser, buffer) {
  analyser.getFloatTimeDomainData(buffer)
  let sum = 0
  for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i]
  return Math.sqrt(sum / buffer.length)
}
