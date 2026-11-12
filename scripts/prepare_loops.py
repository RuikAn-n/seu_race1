#!/usr/bin/env python3
"""Build sample-accurate loop assets from the full-length AIF renders.

The AIF exports contain the 8 musical bars followed by a release tail.
A seamless loop needs exactly `bars * beatsPerBar * 60 / bpm` seconds, with
the release tail folded back onto the start (where it would ring over the
loop seam during playback).

Usage (macOS, needs `afconvert`, numpy and scipy):
    python3 scripts/prepare_loops.py

Writes public/audio/<name>.flac for every track listed below.
"""

import shutil
import subprocess
import sys
import tempfile
import warnings
from pathlib import Path

import numpy as np
import scipy.io.wavfile as wavfile

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'public' / 'audio'

# Keep in sync with src/config/project.js
BPM = 90
BEATS_PER_BAR = 4
LOOP_BARS = 8
TRACK_NAMES = ['工作室大钢琴', '新灵魂乐', '根源直立']


def run(*args):
    subprocess.run(args, check=True, capture_output=True)


def main():
    if not shutil.which('afconvert'):
        sys.exit('afconvert not found (macOS only).')

    loop_seconds = LOOP_BARS * BEATS_PER_BAR * 60 / BPM
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        for name in TRACK_NAMES:
            source = ROOT / f'{name}.aif'
            if not source.exists():
                sys.exit(f'missing source render: {source}')

            pcm_in = tmp / f'{name}-in.wav'
            pcm_out = tmp / f'{name}-out.wav'
            run('afconvert', '-f', 'WAVE', '-d', 'LEI16', str(source), str(pcm_in))

            with warnings.catch_warnings():
                warnings.simplefilter('ignore', wavfile.WavFileWarning)
                rate, samples = wavfile.read(pcm_in)

            loop_frames = round(loop_seconds * rate)
            if len(samples) < loop_frames:
                sys.exit(f'{name}: render is shorter than {LOOP_BARS} bars')

            loop = samples[:loop_frames].astype(np.int32)
            tail = samples[loop_frames:].astype(np.int32)
            loop[: len(tail)] += tail

            peak = np.abs(loop).max()
            if peak > 32767:
                sys.exit(f'{name}: folding the tail would clip (peak {peak})')

            wavfile.write(pcm_out, rate, loop.astype(np.int16))
            target = OUT_DIR / f'{name}.flac'
            run('afconvert', '-f', 'flac', '-d', 'flac', str(pcm_out), str(target))
            print(f'{target.relative_to(ROOT)}: {loop_frames} frames @ {rate} Hz '
                  f'({loop_frames / rate:.6f}s, tail folded {len(tail) / rate * 1000:.0f} ms)')


if __name__ == '__main__':
    main()
