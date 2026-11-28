import { FrameRenderer, evaluateKeyframes } from './renderer.js';
import { Mp4Muxer, encodeWav } from './mp4.js';
import { clamp } from './utils.js';

const VIDEO_CODECS = ['avc1.640028', 'avc1.4d001f', 'avc1.42001f'];

async function pickVideoCodec(options) {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const codec of VIDEO_CODECS) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec,
        width: options.width,
        height: options.height,
        bitrate: options.bitrate || 8_000_000,
        framerate: options.fps
      });
      if (support.supported) return codec;
    } catch {}
  }
  return null;
}

async function decodeProjectAudio(project) {
  if (typeof AudioContext === 'undefined') return new Map();
  const context = new AudioContext();
  const decoded = new Map();
  try {
    for (const item of project.media) {
      if (!item.src || !['audio', 'video'].includes(item.kind)) continue;
      try {
        const response = await fetch(item.src);
        const buffer = await response.arrayBuffer();
        decoded.set(item.id, await context.decodeAudioData(buffer.slice(0)));
      } catch {}
    }
  } finally {
    await context.close();
  }
  return decoded;
}

async function mixAudio(project, decoded, duration, sampleRate = 48000) {
  if (!decoded.size || typeof OfflineAudioContext === 'undefined') return null;
  const context = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * sampleRate)), sampleRate);
  const master = context.createGain();
  master.gain.value = project.audio?.masterVolume ?? 1;
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -10;
  compressor.knee.value = 12;
  compressor.ratio.value = 4;
  compressor.attack.value = .005;
  compressor.release.value = .18;
  master.connect(compressor).connect(context.destination);
  const soloActive = project.tracks.some((track) => track.solo);

  for (let trackIndex = 0; trackIndex < project.tracks.length; trackIndex += 1) {
    const track = project.tracks[trackIndex];
    if (!['audio', 'video'].includes(track.kind) || track.muted || (soloActive && !track.solo)) continue;
    for (const clip of project.clips.filter((item) => item.track === trackIndex && ['audio', 'video'].includes(item.type))) {
      const buffer = decoded.get(clip.fileId);
      if (!buffer) continue;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = clip.speed || 1;
      const gain = context.createGain();
      const start = clip.start;
      const end = clip.start + clip.duration;
      gain.gain.setValueAtTime(0, 0);
      const steps = Math.max(1, Math.ceil(clip.duration / .05));
      for (let step = 0; step <= steps; step += 1) {
        const local = clip.duration * step / steps;
        let value = evaluateKeyframes(clip, 'volume', local, clip.volume ?? 1) * (track.volume ?? 1);
        if (clip.audioFadeIn > 0) value *= clamp(local / clip.audioFadeIn, 0, 1);
        if (clip.audioFadeOut > 0) value *= clamp((clip.duration - local) / clip.audioFadeOut, 0, 1);
        gain.gain.setValueAtTime(clamp(value, 0, 2), clamp(start + local, 0, duration));
      }
      gain.gain.setValueAtTime(0, Math.min(duration, end + .001));
      source.connect(gain).connect(master);
      try { source.start(start, Math.max(0, clip.trimStart || 0)); source.stop(end); } catch {}
    }
  }
  return context.startRendering();
}

async function encodeAudio(audioBuffer, encoder, muxer, signal, onProgress) {
  const sampleRate = audioBuffer.sampleRate;
  const channels = audioBuffer.numberOfChannels;
  const blockSize = 1024;
  const left = audioBuffer.getChannelData(0);
  const right = audioBuffer.getChannelData(Math.min(1, channels - 1));
  for (let offset = 0; offset < audioBuffer.length; offset += blockSize) {
    if (signal?.aborted) throw new DOMException('导出已取消', 'AbortError');
    const frames = Math.min(blockSize, audioBuffer.length - offset);
    const planar = new Float32Array(frames * 2);
    planar.set(left.subarray(offset, offset + frames), 0);
    planar.set(right.subarray(offset, offset + frames), frames);
    const data = new AudioData({
      format: 'f32-planar', sampleRate, numberOfFrames: frames, numberOfChannels: 2,
      timestamp: Math.round(offset / sampleRate * 1e6), data: planar
    });
    encoder.encode(data);
    data.close();
    while (encoder.encodeQueueSize > 8) await new Promise((resolve) => setTimeout(resolve, 2));
    if (offset % (blockSize * 64) === 0) onProgress(.02 + .08 * offset / audioBuffer.length, '离线混音');
  }
  await encoder.flush();
}

export async function exportOfflineMp4(project, options, onProgress = () => {}, signal) {
  const codec = await pickVideoCodec(options);
  if (!codec) return null;
  const duration = Math.max(.2, project.duration);
  const fps = Math.max(1, options.fps);
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const frameDurationUs = Math.round(1e6 / fps);
  const muxer = new Mp4Muxer({ width: options.width, height: options.height, fps, sampleRate: 48000, channels: 2 });
  const errors = [];
  let videoConfigReady = false;

  const videoEncoder = new VideoEncoder({
    output: (chunk, metadata) => {
      if (metadata?.decoderConfig?.description) {
        muxer.setVideoConfig({ description: metadata.decoderConfig.description });
        videoConfigReady = true;
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      muxer.addVideo(data, { timestamp: chunk.timestamp, duration: chunk.duration || frameDurationUs, key: chunk.type === 'key' });
    },
    error: (error) => errors.push(error)
  });
  videoEncoder.configure({ codec, width: options.width, height: options.height, bitrate: options.bitrate || 8_000_000, framerate: fps });

  const decodedAudio = await decodeProjectAudio(project);
  const audioBuffer = await mixAudio(project, decodedAudio, duration, 48000);
  let audioEncoder = null;
  if (audioBuffer && typeof AudioEncoder !== 'undefined') {
    try {
      const support = await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192_000 });
      if (support.supported) {
        audioEncoder = new AudioEncoder({
          output: (chunk, metadata) => {
            if (metadata?.decoderConfig?.description) muxer.setAudioConfig({ description: metadata.decoderConfig.description });
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            muxer.addAudio(data, { timestamp: chunk.timestamp, duration: chunk.duration || Math.round(1024 / 48000 * 1e6) });
          },
          error: (error) => errors.push(error)
        });
        audioEncoder.configure({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192_000 });
      }
    } catch {}
  }

  try {
    if (audioEncoder && audioBuffer) await encodeAudio(audioBuffer, audioEncoder, muxer, signal, onProgress);
    const canvas = document.createElement('canvas');
    canvas.width = options.width;
    canvas.height = options.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    const renderer = new FrameRenderer(project, { muted: true });
    const keyInterval = Math.max(1, Math.round(fps * 2));
    for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
      if (signal?.aborted) throw new DOMException('导出已取消', 'AbortError');
      if (errors.length) throw errors[0];
      const time = Math.min(duration - 1e-6, frameIndex / fps);
      await renderer.seek(time);
      renderer.render(ctx, time, { seeking: true, playing: false });
      const frame = new VideoFrame(canvas, { timestamp: Math.round(frameIndex * 1e6 / fps), duration: frameDurationUs });
      videoEncoder.encode(frame, { keyFrame: frameIndex % keyInterval === 0 });
      frame.close();
      while (videoEncoder.encodeQueueSize > 8) await new Promise((resolve) => setTimeout(resolve, 2));
      if (frameIndex % Math.max(1, Math.round(fps)) === 0) onProgress(.1 + .88 * frameIndex / totalFrames, '逐帧编码');
    }
    await videoEncoder.flush();
    if (errors.length) throw errors[0];
    if (!videoConfigReady) throw new Error('H.264 编码器未返回 avcC 配置');
    renderer.dispose();
    onProgress(.99, '封装 MP4');
    return { blob: muxer.finalize(), audioSkipped: !audioEncoder, durationSec: duration, frames: totalFrames };
  } finally {
    if (videoEncoder.state !== 'closed') videoEncoder.close();
    if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
  }
}

export async function exportAudioWav(project, options = {}, onProgress = () => {}, signal) {
  const decoded = await decodeProjectAudio(project);
  const audioBuffer = await mixAudio(project, decoded, project.duration, options.sampleRate || 48000);
  if (!audioBuffer) throw new Error('没有可混合的音频素材');
  if (signal?.aborted) throw new DOMException('导出已取消', 'AbortError');
  const channels = [audioBuffer.getChannelData(0), audioBuffer.getChannelData(Math.min(1, audioBuffer.numberOfChannels - 1))];
  onProgress(1, 'WAV 导出完成');
  return encodeWav(channels, audioBuffer.sampleRate);
}
