export function drawWaveform(scopeContext, source) {
  const { width, height } = scopeContext.canvas;
  const sw = Math.min(320, source.width);
  const sh = Math.min(180, source.height);
  const sample = document.createElement('canvas');
  sample.width = sw;
  sample.height = sh;
  const sampleContext = sample.getContext('2d', { willReadFrequently: true });
  sampleContext.drawImage(source, 0, 0, sw, sh);
  const data = sampleContext.getImageData(0, 0, sw, sh).data;
  scopeContext.clearRect(0, 0, width, height);
  scopeContext.fillStyle = '#0d0d0f';
  scopeContext.fillRect(0, 0, width, height);
  scopeContext.strokeStyle = 'rgba(255,255,255,.08)';
  scopeContext.lineWidth = 1;
  for (let i = 1; i < 4; i += 1) {
    scopeContext.beginPath(); scopeContext.moveTo(width * i / 4, 0); scopeContext.lineTo(width * i / 4, height); scopeContext.stroke();
    scopeContext.beginPath(); scopeContext.moveTo(0, height * i / 4); scopeContext.lineTo(width, height * i / 4); scopeContext.stroke();
  }
  const colors = ['rgba(255,80,80,.55)', 'rgba(80,255,120,.55)', 'rgba(90,140,255,.55)'];
  for (let channel = 0; channel < 3; channel += 1) {
    scopeContext.strokeStyle = colors[channel];
    scopeContext.beginPath();
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(sw - 1, Math.floor(x / width * sw));
      let min = 255;
      let max = 0;
      for (let y = 0; y < sh; y += 2) {
        const value = data[(y * sw + sx) * 4 + channel];
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
      const yMin = height - min / 255 * height;
      const yMax = height - max / 255 * height;
      if (x === 0) scopeContext.moveTo(x, yMin);
      else scopeContext.lineTo(x, yMin);
      scopeContext.lineTo(x, yMax);
    }
    scopeContext.stroke();
  }
}

export function drawVectorscope(scopeContext, source) {
  const { width, height } = scopeContext.canvas;
  const sw = Math.min(240, source.width);
  const sh = Math.min(135, source.height);
  const sample = document.createElement('canvas');
  sample.width = sw;
  sample.height = sh;
  const sampleContext = sample.getContext('2d', { willReadFrequently: true });
  sampleContext.drawImage(source, 0, 0, sw, sh);
  const data = sampleContext.getImageData(0, 0, sw, sh).data;
  scopeContext.clearRect(0, 0, width, height);
  scopeContext.fillStyle = '#0d0d0f';
  scopeContext.fillRect(0, 0, width, height);
  scopeContext.save();
  scopeContext.translate(width / 2, height / 2);
  scopeContext.strokeStyle = 'rgba(255,255,255,.1)';
  for (const radius of [width * .18, width * .36, width * .48]) {
    scopeContext.beginPath(); scopeContext.arc(0, 0, radius, 0, Math.PI * 2); scopeContext.stroke();
  }
  scopeContext.beginPath(); scopeContext.moveTo(-width / 2, 0); scopeContext.lineTo(width / 2, 0); scopeContext.moveTo(0, -height / 2); scopeContext.lineTo(0, height / 2); scopeContext.stroke();
  scopeContext.fillStyle = 'rgba(180,200,255,.18)';
  for (let i = 0; i < data.length; i += 16) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const y = .299 * r + .587 * g + .114 * b;
    const cb = b - y;
    const cr = r - y;
    scopeContext.fillRect(cb / 128 * width * .42, cr / 128 * height * .42, 1.2, 1.2);
  }
  scopeContext.restore();
}
