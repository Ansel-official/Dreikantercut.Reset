function parseTimestamp(value) {
  const match = value.trim().match(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if (!match) return 0;
  const [, h, m, s, ms] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
}

export function parseSRT(text) {
  const normalized = String(text || '').replace(/^\uFEFF/, '').replace(/\r/g, '');
  const blocks = normalized.split(/\n\s*\n/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const timeIndex = lines.findIndex((line) => line.includes('-->'));
    if (timeIndex < 0) continue;
    const [startText, endText] = lines[timeIndex].split('-->');
    const start = parseTimestamp(startText);
    const end = parseTimestamp(endText);
    const content = lines.slice(timeIndex + 1).join('\n').replace(/<[^>]+>/g, '');
    if (end > start && content) cues.push({ start, end, text: content });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function formatTimestamp(seconds) {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function formatSRT(cues) {
  return [...cues]
    .sort((a, b) => a.start - b.start)
    .map((cue, index) => `${index + 1}\n${formatTimestamp(cue.start)} --> ${formatTimestamp(cue.end)}\n${cue.text.trim()}\n`)
    .join('\n');
}

export function cuesFromProject(project) {
  return project.clips
    .filter((clip) => clip.type === 'text' && clip.subtitle !== false)
    .map((clip) => ({ start: clip.start, end: clip.start + clip.duration, text: clip.text || '' }))
    .sort((a, b) => a.start - b.start);
}
