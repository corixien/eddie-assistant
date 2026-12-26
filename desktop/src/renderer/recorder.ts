/**
 * Eigene Aufnahme für das Diktat: Pegel für die Anzeige und am Ende ein WAV (16 kHz, mono, 16 Bit).
 */
export interface Recording {
  /** Lautstärke jetzt, 0 bis 1 */
  level(): number;
  stop(): Promise<Uint8Array>;
  cancel(): void;
}

const RATE = 16_000;

function wav(samples: Float32Array): Uint8Array {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, value: string) => [...value].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  out.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, RATE, true);
  out.setUint32(28, RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, 'data');
  out.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => out.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, v)) * 32767), true));
  return new Uint8Array(out.buffer);
}

/** Die Tonspur einer Datei als WAV-Stücke, die sich einzeln abschreiben lassen. */
export async function speech(file: Blob, seconds: number): Promise<Uint8Array[]> {
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    const samples = await mono(audio);
    const parts: Uint8Array[] = [];
    for (let at = 0; at < samples.length && parts.length < 60; at += seconds * RATE) parts.push(wav(samples.subarray(at, at + seconds * RATE)));
    return parts;
  } finally {
    void context.close();
  }
}

async function mono(audio: AudioBuffer): Promise<Float32Array> {
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * RATE)), RATE);
  const source = offline.createBufferSource();
  source.buffer = audio;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

export async function record(): Promise<Recording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  } catch {
    throw new Error('Das Mikrofon ist nicht verfügbar. Prüfe die Freigabe in den Windows-Einstellungen.');
  }
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  const block = new Float32Array(analyser.fftSize);
  const recorder = new MediaRecorder(stream);
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  recorder.start();

  const release = () => {
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
  };

  return {
    level() {
      analyser.getFloatTimeDomainData(block);
      const rms = Math.sqrt(block.reduce((sum, v) => sum + v * v, 0) / block.length);
      return Math.min(1, Math.sqrt(rms) * 2.2);
    },
    async stop() {
      const ended = new Promise((done) => (recorder.onstop = done));
      recorder.stop();
      await ended;
      try {
        return wav(await mono(await context.decodeAudioData(await new Blob(parts).arrayBuffer())));
      } finally {
        release();
      }
    },
    cancel() {
      if (recorder.state !== 'inactive') recorder.stop();
      release();
    },
  };
}
