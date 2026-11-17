import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BIG_BAND_PARTS, BIG_BAND_SECTIONS } from '../src/config/bigBand.js';
import { PROJECT } from '../src/config/project.js';
import { variantOf } from '../src/score/bigBandScore.js';
import { BARS_PER_CHORUS } from '../src/score/form.js';
import { TAKE_BARS, TAKES, TOTAL_BARS, recordingTracks } from '../src/score/recordingTakes.js';
import { cutLoop, matchPartFiles, mixdown } from '../scripts/lib/stems.js';
import { readWav, writeWav } from '../scripts/lib/wav.js';

const BEATS = PROJECT.beatsPerBar;
const barSeconds = (BEATS * 60) / PROJECT.bpm;

describe('recorded band: recording session', () => {
  it('has one take per chorus and level, a bar of tail apart', () => {
    assert.deepEqual(TAKES.map(({ name }) => name), ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']);
    TAKES.forEach((take, index) => {
      assert.equal(take.startBar, index * TAKE_BARS);
      assert.equal(take.variant, variantOf(take.scene, take.level));
    });
    assert.equal(TOTAL_BARS, TAKES.length * (BARS_PER_CHORUS + 1));
  });

  it('writes one track per part, named as in the Logic template, every note inside its take', () => {
    const tracks = recordingTracks();
    assert.deepEqual(tracks.map(({ name }) => name), BIG_BAND_PARTS.map(({ name }) => name));
    tracks.forEach(({ name, notes }) => notes.forEach(({ start }) => {
      const take = TAKES.find(({ startBar }) => start >= startBar * BEATS && start < (startBar + BARS_PER_CHORUS) * BEATS);
      assert.ok(take, `${name}: note at beat ${start} falls in a tail bar`);
    }));
  });

  it('every section plays in every take', () => {
    const tracks = recordingTracks();
    BIG_BAND_SECTIONS.forEach((section) => TAKES.forEach(({ name, startBar }) => {
      const inTake = tracks
        .filter(({ sectionId }) => sectionId === section.id)
        .flatMap(({ notes }) => notes)
        .filter(({ start }) => start >= startBar * BEATS && start < (startBar + TAKE_BARS) * BEATS);
      assert.ok(inTake.length > 0, `${section.id} is silent in take ${name}`);
    }));
  });
});

describe('recorded band: preparing stems', () => {
  it('reads back the 16-bit WAV it writes, and reads 24-bit and float files', () => {
    const channels = [Float32Array.from([0, 0.5, -0.5, 0.25]), Float32Array.from([1, -1, 0.1, 0])];
    const back = readWav(writeWav({ sampleRate: 44100, channels }));
    assert.equal(back.sampleRate, 44100);
    back.channels.forEach((channel, c) => channel.forEach((value, i) => assert.ok(Math.abs(value - channels[c][i]) < 1e-4)));

    const header = (format, bits, dataBytes) => {
      const out = Buffer.alloc(44 + dataBytes);
      out.write('RIFF', 0, 'ascii');
      out.writeUInt32LE(36 + dataBytes, 4);
      out.write('WAVEfmt ', 8, 'ascii');
      out.writeUInt32LE(16, 16);
      out.writeUInt16LE(format, 20);
      out.writeUInt16LE(1, 22);
      out.writeUInt32LE(48000, 24);
      out.writeUInt16LE(bits, 34);
      out.write('data', 36, 'ascii');
      out.writeUInt32LE(dataBytes, 40);
      return out;
    };
    const pcm24 = header(1, 24, 6);
    pcm24.writeIntLE(4194304, 44, 3); // 0.5
    pcm24.writeIntLE(-8388608, 47, 3); // -1
    assert.deepEqual([...readWav(pcm24).channels[0]], [0.5, -1]);
    const float = header(3, 32, 8);
    float.writeFloatLE(0.25, 44);
    float.writeFloatLE(-0.75, 48);
    assert.deepEqual([...readWav(float).channels[0]], [0.25, -0.75]);
  });

  it('matches exported files to parts despite prefixes, and never confuses Trumpet 1 with Trumpet 12', () => {
    const parts = [{ id: 't1', name: 'Trumpet 1' }, { id: 'bt', name: 'Bass Trombone' }, { id: 'tb1', name: 'Trombone 1' }, { id: 'p', name: 'Piano' }];
    const { matches, missing } = matchPartFiles(parts, ['模拟指挥大乐队_Trumpet 12.wav', '02 Trumpet 1.wav', 'Bass Trombone.wav', 'Trombone 1.WAV', 'notes.txt']);
    assert.equal(matches.get('t1'), '02 Trumpet 1.wav');
    assert.equal(matches.get('bt'), 'Bass Trombone.wav');
    assert.equal(matches.get('tb1'), 'Trombone 1.WAV');
    assert.deepEqual(missing, ['Piano']);
  });

  it('mixes mono and stereo parts, and folds a take\'s tail onto its start', () => {
    const [left, right] = mixdown([
      { channels: [Float32Array.from([1, 1, 1])] },
      { channels: [Float32Array.from([0, 1]), Float32Array.from([2, 2])] },
    ]);
    assert.deepEqual([...left], [1, 2, 1]);
    assert.deepEqual([...right], [3, 3, 1]);
    const [loop] = cutLoop([Float32Array.from([9, 1, 2, 3, 4, 0.5, 0.25, 7])], 1, 4, 2);
    assert.deepEqual([...loop], [1.5, 2.25, 3, 4]);
  });

  it('turns a Logic export into one loop per section and passage, with a manifest', () => {
    const work = mkdtempSync(join(tmpdir(), 'band-stems-'));
    try {
      const from = join(work, 'export');
      const out = join(work, 'band');
      const sampleRate = 4000;
      const frames = Math.round((TOTAL_BARS + 1) * barSeconds * sampleRate);
      mkdirSync(from);
      BIG_BAND_PARTS.forEach((part, index) => {
        const channel = new Float32Array(frames);
        // A click at the start of every take, plus a tail ringing into the bar after it.
        TAKES.forEach(({ startBar }) => {
          channel[Math.round(startBar * barSeconds * sampleRate)] = 0.01 * (index + 1);
          channel[Math.round((startBar + BARS_PER_CHORUS) * barSeconds * sampleRate) + 10] = 0.02;
        });
        writeFileSync(join(from, `Project_${part.name}.wav`), writeWav({ sampleRate, channels: [channel] }));
      });

      const script = fileURLToPath(new URL('../scripts/prepare-band-stems.js', import.meta.url));
      const run = spawnSync(process.execPath, [script, '--from', from, '--out', out], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);

      const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
      assert.equal(manifest.sampleRate, sampleRate);
      assert.ok(Math.abs(manifest.loopSeconds - BARS_PER_CHORUS * barSeconds) < 1e-9);
      assert.deepEqual(Object.keys(manifest.stems).sort(), BIG_BAND_SECTIONS.map(({ id }) => id).sort());
      Object.values(manifest.stems).forEach((byVariant) => {
        assert.deepEqual(Object.keys(byVariant).sort(), TAKES.map(({ variant }) => variant).sort());
      });
      assert.equal(readdirSync(out).filter((file) => /\.(wav|flac)$/.test(file)).length, BIG_BAND_SECTIONS.length * TAKES.length);

      const wavStem = manifest.stems.drums['A:1'];
      if (wavStem.endsWith('.wav')) {
        const stem = readWav(readFileSync(join(out, wavStem)));
        assert.equal(stem.channels[0].length, Math.round(BARS_PER_CHORUS * barSeconds * sampleRate));
        assert.ok(stem.channels[0][0] > 0, 'the take starts on its first sample');
        assert.ok(stem.channels[0][10] > 0, 'the tail is folded onto the start');
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
