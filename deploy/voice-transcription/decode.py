import io
import sys

import av


SAMPLE_RATE = 16_000
MAX_BYTES = 3 * 1024 * 1024
MAX_PCM_BYTES = SAMPLE_RATE * 22 * 2


def main():
    # A seekable memory buffer handles MP4 metadata after the audio without a file.
    media_format = sys.argv[1]
    audio = io.BytesIO(sys.stdin.buffer.read(MAX_BYTES))
    written = 0
    try:
        with av.open(audio, format=media_format, options={'protocol_whitelist': 'pipe'}) as container:
            if not container.streams.audio:
                return 2
            stream = container.streams.audio[0]
            stream.codec_context.thread_count = 1
            resampler = av.AudioResampler(format='s16', layout='mono', rate=SAMPLE_RATE)
            for frame in container.decode(stream):
                for sample in resampler.resample(frame):
                    written += sample.samples * 2
                    if written > MAX_PCM_BYTES:
                        return 3
                    sys.stdout.buffer.write(bytes(sample.planes[0])[:sample.samples * 2])
            for sample in resampler.resample(None):
                written += sample.samples * 2
                if written > MAX_PCM_BYTES:
                    return 3
                sys.stdout.buffer.write(bytes(sample.planes[0])[:sample.samples * 2])
    except (av.FFmpegError, ValueError):
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
