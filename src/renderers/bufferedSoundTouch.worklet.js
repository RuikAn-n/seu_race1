import { SoundTouchProcessorBase, STANDARD_PARAMETER_DESCRIPTORS } from '@soundtouchjs/worklet-base';

class BufferedSoundTouch extends SoundTouchProcessorBase {
  static get parameterDescriptors() {
    return STANDARD_PARAMETER_DESCRIPTORS;
  }

  constructor(options) {
    super('[BufferedSoundTouch]', { sampleRate, ...options.processorOptions });
    this.reserveFrames = Math.ceil(sampleRate * 0.064);
    this.primed = false;
    this._pipe.setStretchParameters({ sequenceMs: 64, seekWindowMs: 16 });
  }

  extractSamples(left, right, frameCount, available, parameters) {
    if (!this.primed) {
      // SoundTouch outputs batches. Keep a small reserve so a longer gap
      // between batches during a tempo change does not become missing audio.
      this.primed = this._pipe.outputBuffer.frameCount >= this.reserveFrames + frameCount;
    }
    return super.extractSamples(left, right, frameCount, this.primed ? available : 0, parameters);
  }

  onProcessComplete({ available, outputRms, outputPeak }) {
    if (this._blockCount % 100 === 0) {
      this.port.postMessage({
        type: 'metrics',
        framesBuffered: available,
        underrunCount: this._underrunCount,
        blockCount: this._blockCount,
        outputRms,
        outputPeak,
      });
    }
  }
}

// Use the name expected by the existing SoundTouchNode main-thread wrapper.
registerProcessor('soundtouch-processor', BufferedSoundTouch);
