export type Sound = 'card' | 'chips' | 'shuffle' | 'wheel';

/** Noise that is always the same, from a shift register: sound needs no chance either. */
export function noise(length: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(length);
  let r = 0xace1;
  for (let i = 0; i < length; i++) { r = (r >>> 1) ^ (r & 1 ? 0xb400 : 0); out[i] = r / 0x8000 - 1; }
  return out;
}

/** Small sounds of a table, made by the browser. Nothing is made before the first one. */
export class TableSounds {
  private ctx: AudioContext | undefined;
  private hiss: AudioBuffer | undefined;

  play(sound: Sound): void {
    if (typeof AudioContext === 'undefined') return;
    const ctx = (this.ctx ??= new AudioContext());
    // A browser makes no sound before somebody has touched the page. What was meant for then is not made up for later.
    if (ctx.state === 'suspended') { void ctx.resume().catch(() => undefined); return; }
    const at = ctx.currentTime;
    if (sound === 'card') this.swish(ctx, at, 0.09, 2_400, 0.16);
    else if (sound === 'shuffle') for (let i = 0; i < 14; i++) this.swish(ctx, at + i * 0.055, 0.03, 3_200 + (i % 3) * 300, 0.09);
    // Pegs at a flapper, slower and slower.
    else if (sound === 'wheel') for (let i = 0; i < 18; i++) this.clink(ctx, at + 0.05 * i + 0.0035 * i * i, 900);
    else for (let i = 0; i < 4; i++) this.clink(ctx, at + i * 0.08, 2_600 + (i % 2) * 420);
  }
  close(): void { void this.ctx?.close().catch(() => undefined); this.ctx = undefined; this.hiss = undefined; }

  private fade(ctx: AudioContext, at: number, seconds: number, volume: number): GainNode {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    gain.connect(ctx.destination);
    return gain;
  }
  private swish(ctx: AudioContext, at: number, seconds: number, pitch: number, volume: number): void {
    if (!this.hiss) { this.hiss = ctx.createBuffer(1, Math.ceil(ctx.sampleRate / 4), ctx.sampleRate); this.hiss.copyToChannel(noise(this.hiss.length), 0); }
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    source.buffer = this.hiss;
    filter.type = 'bandpass';
    filter.frequency.value = pitch;
    source.connect(filter).connect(this.fade(ctx, at, seconds, volume));
    source.start(at);
    source.stop(at + seconds);
  }
  private clink(ctx: AudioContext, at: number, pitch: number): void {
    const tone = ctx.createOscillator();
    tone.type = 'triangle';
    tone.frequency.value = pitch;
    tone.connect(this.fade(ctx, at, 0.06, 0.08));
    tone.start(at);
    tone.stop(at + 0.06);
  }
}
