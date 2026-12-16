// The AudioContext resamples the microphone to 16 kHz. Flush the last partial packet on stop.
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frames = new Float32Array(1600)
    this.used = 0
    this.port.onmessage = () => {
      this.done = true
      if (this.used) this.port.postMessage(this.frames.slice(0, this.used))
      this.port.postMessage('end')
    }
  }
  process(inputs) {
    if (this.done) return false
    const samples = inputs[0][0]
    if (samples) for (const value of samples) {
      this.frames[this.used++] = value
      if (this.used === this.frames.length) {
        this.port.postMessage(this.frames)
        this.used = 0
      }
    }
    return true
  }
}
registerProcessor('deca-capture', VoiceCapture)
