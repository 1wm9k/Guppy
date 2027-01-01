"""Generate original spoken QA fixtures using already verified local weights.

Usage: asr-speech.py <audiocpp_cli> <tiny-voca GGUF> <sanoTTS GGUF>
                     <eSpeak library> <eSpeak data> <output folder>
No downloads, recordings or global installation. Ukrainian is deliberately
an approximate-accent fixture produced by the Russian Sano voice; it tests
request routing and actual transcript support, not Ukrainian accuracy.
"""
from pathlib import Path
import os
import subprocess
import sys
import wave

cli, tiny, sano, library, data, destination = (Path(s).resolve() for s in sys.argv[1:])
destination.mkdir(parents=True, exist_ok=True)
child_env = {**os.environ, 'LD_LIBRARY_PATH': os.pathsep.join((str(cli.parent), str(library.parent), os.environ.get('LD_LIBRARY_PATH', '')))}
for lang, phrase, family, model in (
    ('en', 'Hello, this is a small test recording. A red boat is on the river.', 'tiny_voca', tiny),
    ('ru', 'Привет, это небольшая тестовая запись. Красная лодка плывёт по реке.', 'sanotts', sano),
    ('uk', 'Доброго ранку, це тестовий запис. Мама читає книгу. Червоний човен пливе по річці.', 'sanotts', sano),
):
    output = destination / (lang + '.wav')
    options = ['--voice-id', 'M2'] if family == 'tiny_voca' else [
        '--session-option', 'sanotts.espeak_library_path=' + str(library),
        '--session-option', 'sanotts.espeak_data_path=' + str(data),
    ]
    subprocess.run([str(cli), '--task', 'tts', '--family', family, '--model', str(model), '--backend', 'cpu', '--threads', '4', '--text', phrase, '--out', str(output), *options], env=child_env, check=True)
    with wave.open(str(output), 'rb') as wav:
        assert wav.getsampwidth() == 2 and wav.getnchannels() == 1 and wav.getnframes() > wav.getframerate()
        print(lang, wav.getnframes() / wav.getframerate(), wav.getframerate(), flush=True)
