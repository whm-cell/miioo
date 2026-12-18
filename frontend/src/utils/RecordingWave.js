/** 重新编码单声道 PCM WAV，固定32kHz并校验解码后时长/体积。 */
import { validateRecording } from './VoiceClonePolicy.js';
export async function recordingToWave(blob, parameters, autoStopSeconds) {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    // 定时停录回调可能晚于上限。仅去掉自动停止时多录的尾部，手动样本仍按实际时长校验。
    const duration = autoStopSeconds ? Math.min(decoded.duration, autoStopSeconds) : decoded.duration;
    const frames = Math.ceil(duration * 32000);
    validateRecording(duration, 44 + frames * 2, parameters);
    const offline = new OfflineAudioContext(1, frames, 32000);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const audio = await offline.startRendering();
    const buffer = new ArrayBuffer(44 + audio.length * 2);
    const view = new DataView(buffer);
    const write = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
    write(0, 'RIFF');
    view.setUint32(4, buffer.byteLength - 8, true);
    write(8, 'WAVE');
    write(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, audio.sampleRate, true);
    view.setUint32(28, audio.sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, audio.length * 2, true);
    const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
    for (let index = 0; index < audio.length; index += 1) {
      const sample = Math.max(-1, Math.min(1, channels.reduce((sum, channel) => sum + channel[index], 0) / channels.length));
      view.setInt16(44 + index * 2, sample * (sample < 0 ? 32768 : 32767), true);
    }
    validateRecording(audio.duration, buffer.byteLength, parameters);
    return new File([buffer], 'voice-recording.wav', { type: 'audio/wav' });
  } finally {
    await context.close();
  }
}
