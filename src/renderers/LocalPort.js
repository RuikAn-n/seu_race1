import { LOCAL_PORT_ID } from '../config/generalMidi.js';

// The same GM messages as the system device, without a driver or MIDI permission.
export class LocalPort {
  id = LOCAL_PORT_ID;
  name = '本机合成 · GeneralUser GS';
  state = 'connected';

  async prepare() {
    const ctx = this.ctx ??= new AudioContext({ latencyHint: 'interactive' });
    const resume = ctx.resume();
    if (!this.synth) {
      try {
        const [{ WorkletSynthesizer }, bank] = await Promise.all([
          import('spessasynth_lib'),
          fetch('/bank/GeneralUser-GS.sf2').then(r => {
            if (!r.ok || r.headers.get('content-type')?.includes('text/html')) throw Error('SoundFont unavailable');
            return r.arrayBuffer();
          }),
          ctx.audioWorklet.addModule('/bank/processor.js'), resume,
        ]);
        const synth = new WorkletSynthesizer(ctx);
        await synth.soundBankManager.addSoundBank(bank, 'GeneralUser');
        await synth.isReady;
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -9;
        limiter.knee.value = 6;
        limiter.ratio.value = 8;
        synth.connect(limiter);
        limiter.connect(ctx.destination);
        this.synth = synth;
      } catch (err) {
        await this.dispose();
        throw err;
      }
    }
    await resume;
  }

  send(bytes, stamp) {
    const now = this.ctx.currentTime;
    const delta = (stamp - performance.now()) / 1000;
    this.synth.sendMessage(bytes, 0, { time: now + Math.max(0, delta) });
  }

  async dispose() {
    this.synth?.destroy();
    this.synth = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') await ctx.close();
  }
}
