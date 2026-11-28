import { FrameRenderer } from './renderer.js';
import { exportAudioWav, exportOfflineMp4 } from './offline-export.js';
import { clamp } from './utils.js';

const MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm'
];

function waitForMedia(renderer, timeout = 8000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const pending = [...renderer.elements.values()].some((element) => element.readyState < 1);
      if (!pending || Date.now() - started > timeout) resolve();
      else setTimeout(check, 80);
    };
    check();
  });
}

async function recordWebM(project, options, onProgress, signal) {
  const canvas = document.createElement('canvas');
  canvas.width = options.width;
  canvas.height = options.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  const renderer = new FrameRenderer(project, { muted: false });
  await waitForMedia(renderer);

  let audioContext;
  let audioDestination;
  if (renderer.elements.size > 0) {
    try {
      audioContext = new AudioContext();
      audioDestination = audioContext.createMediaStreamDestination();
      for (const element of renderer.elements.values()) {
        const source = audioContext.createMediaElementSource(element);
        source.connect(audioDestination);
      }
      await audioContext.resume();
    } catch (error) {
      console.warn('Audio capture unavailable', error);
    }
  }

  const stream = canvas.captureStream(options.fps);
  if (audioDestination) {
    for (const track of audioDestination.stream.getAudioTracks()) stream.addTrack(track);
  }
  const mimeType = MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type)) || '';
  const bitrates = { high: 12_000_000, medium: 7_000_000, low: 3_000_000 };
  const recorderOptions = { videoBitsPerSecond: bitrates[options.quality] || 7_000_000 };
  if (mimeType) recorderOptions.mimeType = mimeType;
  const recorder = new MediaRecorder(stream, recorderOptions);
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  const stopped = new Promise((resolve, reject) => {
    recorder.onstop = resolve;
    recorder.onerror = (event) => reject(event.error || new Error('导出失败'));
  });

  if (signal?.aborted) throw new DOMException('导出已取消', 'AbortError');
  const abortHandler = () => { if (recorder.state !== 'inactive') recorder.stop(); };
  signal?.addEventListener('abort', abortHandler, { once: true });

  recorder.start(250);
  const startedAt = performance.now();
  let raf;
  await new Promise((resolve) => {
    const frame = () => {
      const elapsed = (performance.now() - startedAt) / 1000;
      const time = Math.min(elapsed, project.duration);
      renderer.render(ctx, time, { playing: true, seeking: false });
      onProgress(clamp(time / project.duration, 0, 1), time);
      if (elapsed >= project.duration || signal?.aborted) {
        renderer.render(ctx, Math.max(0, project.duration - 1 / options.fps), { playing: false, seeking: true });
        resolve();
      } else raf = requestAnimationFrame(frame);
    };
    frame();
  });
  cancelAnimationFrame(raf);
  if (recorder.state !== 'inactive') recorder.stop();
  await stopped;
  signal?.removeEventListener('abort', abortHandler);
  stream.getTracks().forEach((track) => track.stop());
  renderer.dispose();
  await audioContext?.close();
  if (signal?.aborted) throw new DOMException('导出已取消', 'AbortError');
  return new Blob(chunks, { type: 'video/webm' });
}

export async function exportStillPng(project, options = {}, onProgress = () => {}, signal) {
  const canvas = document.createElement('canvas');
  canvas.width = options.width || project.width;
  canvas.height = options.height || project.height;
  const renderer = new FrameRenderer(project, { muted: true });
  try {
    const time = clamp(options.time ?? project.playhead ?? 0, 0, project.duration);
    await renderer.seek(time);
    renderer.render(canvas.getContext('2d', { alpha: false }), time, { seeking: true, playing: false });
    onProgress(1, '静帧导出完成');
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } finally {
    renderer.dispose();
  }
}

export async function exportVideo(project, options, onProgress = () => {}, signal) {
  if (options.format === 'wav') return exportAudioWav(project, options, onProgress, signal);
  if (options.format === 'png') return exportStillPng(project, options, onProgress, signal);
  if (options.format === 'mp4') {
    onProgress(0, '检查编码能力');
    const offline = await exportOfflineMp4(project, { ...options, bitrate: ({ high: 12_000_000, medium: 7_000_000, low: 3_000_000 }[options.quality] || 7_000_000) }, onProgress, signal);
    if (offline) return offline.blob;
    if (window.dreikantercut?.transcodeMp4) {
      onProgress(0, 'WebCodecs 不可用，使用兼容转码');
      const webm = await recordWebM(project, options, (progress, time) => onProgress(progress * .78, time), signal);
      onProgress(.8, project.duration * .8);
      const data = await webm.arrayBuffer();
      const result = await window.dreikantercut.transcodeMp4({ data, width: options.width, height: options.height, fps: options.fps, quality: options.quality });
      onProgress(1, project.duration);
      return result;
    }
  }
  return recordWebM(project, options, onProgress, signal);
}
