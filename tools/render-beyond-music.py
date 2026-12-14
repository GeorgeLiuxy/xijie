"""Render the three original world scores. Run with Python, NumPy and FFmpeg/libmp3lame."""
from pathlib import Path
import math
import re
import subprocess

import numpy as np

OUT = Path(__file__).resolve().parents[1] / 'frontend/src/world/music'
RATE, BEAT = 44100, 1.2
N = round(32 * BEAT * RATE)
TAU = 2 * math.pi
# Bass + upper voicings. Each piece has eight measures with an independent
# melody, rests and pickup notes. The shared pitches ease scene crossfades.
CHORDS = {
    'C': (48, 55, 60, 64, 74), 'F': (41, 53, 57, 60, 67),
    'a': (45, 52, 55, 60, 64), 'G': (43, 50, 57, 62, 67),
    'e': (40, 52, 55, 59, 62), 'd': (38, 50, 53, 57, 64),
}
SCORES = {
    'courtyard': ('CFaeFdGC', [
        '0:76 1.5:74 2:72', '0.5:67 2:69 3.5:72', '0:76 2.5:79',
        '0:74 1.5:71', '0:72 1:69 1.5:67 2.5:65', '0.5:64 2:69',
        '0:67 1.5:69 2:74 3.5:72', '1:67 2:64']),
    'tide': ('aeFdaCeG', [
        '0:69 2:64 3.5:67', '0.5:71 2.5:67', '0:65 1.5:64 2:60',
        '1.5:62 2.5:69', '0:72 1.5:71 2:69', '0.5:67 2:64',
        '0:59 1:62 2.5:67', '0.5:62 2.5:57']),
    'isles': ('FCGaFeGC', [
        '0:72 0.5:76 2:79', '1:76 1.5:74 3:72', '0:74 2:79 2.5:81',
        '0:84 2:76', '0.5:79 1.5:76 2:72 3:69', '0:71 2:74',
        '0:79 1:74 2.5:69', '0:72 2.5:67']),
}


def score(name, seed):
    rng = np.random.default_rng(seed)
    mix = np.zeros((2, N))
    water = name == 'tide'
    sky = name == 'isles'

    def play(midi, pos, gain, pan, voice):
        pad = voice == 'strings'
        t = np.arange(round(RATE * (7.8 if pad else 5.4))) / RATE
        f = 440 * 2 ** ((midi - 69) / 12)
        x = TAU * f * t
        if pad:
            # Soft bow, slight drift, and overlapping releases.
            phi = rng.uniform(0, TAU)
            a = x + phi + .23 * np.sin(3.4 * t + phi)
            y = np.sin(a) + .56 * np.sin(a * 1.0032 + phi) + .22 * np.sin(a * 2) + .07 * np.sin(a * 3)
            y *= np.sin(math.pi * t / 7.8) ** 1.55
        else:
            # Felt keys, muted plucks and a thin high glass partial.
            ring = voice == 'glass'
            lead = voice == 'keys'
            life = (1.3 if lead else .73) * (1.18 if water else 1)
            y = np.sin(x) + .29 * np.sin(1.0016 * x)
            y += np.exp(-t * 1.7) * (.39 * np.sin(2.003 * x) + .15 * np.sin(3.011 * x))
            y += np.exp(-t * 4) * .09 * np.sin(4.027 * x)
            if ring:
                y += .27 * np.sin(2.71 * x) * np.exp(-t * 1.9)
            y *= -np.expm1(-t / (.017 if lead else .006)) * np.exp(-t / life)
            y *= np.minimum(1, (5.4 - t) / .45)
        start = round((pos * BEAT + rng.uniform(-.016, .016)) * RATE) % N
        end = min(N - start, len(y))
        for channel, weight in zip(mix, (1 - pan, 1 + pan)):
            v = gain * math.sqrt(weight)
            channel[start:start + end] += v * y[:end]
            channel[:len(y) - end] += v * y[end:]  # Wrap the tail into the first bar.

    harmony, melody = SCORES[name]
    for i, (chord, phrase) in enumerate(zip(harmony, melody)):
        tones = CHORDS[chord]
        at = i * 4
        for j, note in enumerate(tones):
            play(note, at - 1.2 + j * .04, [.29, .15, .12, .105, .065][j], [0, -.51, .53, -.29, .34][j], 'strings')
        pattern = [(0, 0), (.75, 1), (1.5, 3), (2.5, 2), (3.25, 1)] if water else (
            [(0, 0), (.5, 2), (1, 3), (2.25, 1), (2.75, 3), (3.5, 4)] if sky else
            [(0, 0), (.5, 1), (1, 2), (2, 3), (3, 1)])
        for when, degree in pattern:
            play(tones[degree], at + when, .39 if not degree else rng.uniform(.13, .24), -.26 + .11 * degree, 'pluck')
        for step in phrase.split():
            beat, key = step.split(':')
            play(int(key), at + float(beat), rng.uniform(.46, .62), .12, 'keys')
        if i % 2 == (1 if water else 0):
            play(tones[3] + 12, at + (3.0 if sky else 2.75), .105 if water else .14, -.46, 'glass')

    # Circular convolution keeps early reflections and the long room tail in
    # the loop even when transitioning from the eighth bar to the first.
    t = np.arange(4 * RATE) / RATE
    room = np.zeros_like(mix)
    for ch in range(2):
        ir = rng.normal(size=len(t)) * np.exp(-t * (1.7 if water else 2.25))
        ir[:round(.034 * RATE)] = 0
        ir /= np.linalg.norm(ir)
        room[ch] = np.fft.irfft(np.fft.rfft(ir, N) * np.fft.rfft(mix[ch] + .33 * mix[1 - ch]), N)
    mix += (.43 if sky else .35) * room
    mix += .115 * np.roll(mix[::-1], round(RATE * BEAT * .75), axis=1)
    # Suppress codec edge transients without inserting a silent pause.
    taper = np.sin(np.linspace(0, math.pi / 2, 120)) ** 2
    mix[:, :len(taper)] *= taper
    mix[:, -len(taper):] *= taper[::-1]
    return mix.T / np.max(np.abs(mix))


def ffmpeg(*args, audio=None):
    return subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-y', *args], input=audio,
                          capture_output=True, check=True)


def loudness(audio):
    res = ffmpeg('-f', 'f32le', '-ar', str(RATE), '-ac', '2', '-i', '-', '-af', 'ebur128',
                 '-f', 'null', '-', audio=audio)
    return float(re.findall(rb'I:\s+(-?[.\d]+) LUFS', res.stderr)[-1])


if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    for seed, name in enumerate(SCORES, 901):
        audio = score(name, seed)
        audio *= 10 ** ((-21 - loudness(audio.astype('<f4').tobytes())) / 20)
        path = OUT / (name + '.mp3')
        ffmpeg('-f', 'f32le', '-ar', str(RATE), '-ac', '2', '-i', '-', '-c:a', 'libmp3lame',
               '-b:a', '96k', '-write_xing', '1', str(path), audio=audio.astype('<f4').tobytes())
        decoded = ffmpeg('-i', str(path), '-f', 'f32le', '-').stdout
        wave = np.frombuffer(decoded, dtype='<f4').reshape(-1, 2)
        seam = np.max(np.abs(wave[0] - wave[-1]))
        lufs, peak = loudness(decoded), 20 * math.log10(np.max(np.abs(wave)))
        print(f'{name}: {len(wave)/RATE}s, {lufs} LUFS, {peak:.1f} dBFS, seam {seam:.6f}, {path.stat().st_size} B', flush=True)
        assert len(wave) == N and seam < .003 and peak < -1 and abs(lufs + 21) < 1
