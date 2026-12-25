// Speichert eine Runde der Drohne als Video. Jedes Bild wird einzeln gerechnet, nicht vom Bildschirm abgefilmt:
// Das Video läuft darum gleichmässig, auch wenn der Computer länger braucht.
const LIBRARY = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/dist/bundles/mediabunny.min.mjs';
const FPS = 30, SECONDS = 36, BITRATE = 12e6;
// scale: Grösse der Gipfelnamen; text: Schriftgrössen für Titel, Untertitel und Quellen.
// Das Hochformat wird auf dem Handy viel kleiner angezeigt, darum dort alles grösser.
const FORMATS = {
  wide: { width: 1920, height: 1080, scale: 1.5, text: [46, 26, 18] },
  tall: { width: 1080, height: 1920, scale: 2.4, text: [64, 36, 22] },
};

/** Browser geben den Videoencoder nur auf localhost und https frei, also nicht übers Heimnetz. */
export const canRecord = 'VideoEncoder' in window;

/**
 * format ist 'wide' (16:9) oder 'tall' (9:16).
 * title und subtitle stehen unten links, credits (Quellenangaben) am unteren Rand.
 * onProgress erhält den Anteil 0 bis 1. Liefert { blob, extension }.
 */
export async function recordOrbit(pano, { format, title, subtitle, credits, onProgress, signal }) {
  const { width, height, scale, text } = FORMATS[format];
  const media = await import(LIBRARY);
  const size = { width, height, bitrate: BITRATE };
  const codec = await media.getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8'], size);
  if (!codec) throw new Error('Kein Videoformat verfügbar');
  signal.throwIfAborted();

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  const mp4 = codec === 'avc';
  const output = new media.Output({
    format: mp4 ? new media.Mp4OutputFormat() : new media.WebMOutputFormat(),
    target: new media.BufferTarget(),
  });
  const source = new media.CanvasSource(canvas, { codec, bitrate: BITRATE });
  output.addVideoTrack(source, { frameRate: FPS });
  try {
    await output.start();
    let i = 0;
    for await (const layers of pano.orbitFrames({ width, height, scale, count: SECONDS * FPS, fps: FPS, signal })) {
      for (const layer of layers) ctx.drawImage(layer, 0, 0, width, height);
      drawCaption(ctx, text, title, subtitle, credits);
      await source.add(i / FPS, 1 / FPS);
      onProgress(++i / (SECONDS * FPS));
    }
    await output.finalize();
  } catch (err) {
    await output.cancel().catch(() => {});
    throw err;
  }
  return { blob: new Blob([output.target.buffer], { type: mp4 ? 'video/mp4' : 'video/webm' }), extension: mp4 ? 'mp4' : 'webm' };
}

function drawCaption(ctx, [large, medium, small], title, subtitle, credits) {
  const { width, height } = ctx.canvas, room = width - 72;
  const text = (string, y) => {
    ctx.strokeText(string, 36, y, room);
    ctx.fillText(string, 36, y, room);
  };
  const font = (size, weight = 400) => { ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`; };
  // Dunkler Verlauf, damit die Schrift auch auf hellem Fels und Schnee lesbar ist
  const shade = ctx.createLinearGradient(0, height - large * 5, 0, height);
  shade.addColorStop(0, '#14202b00');
  shade.addColorStop(1, '#14202bcc');
  ctx.fillStyle = shade;
  ctx.fillRect(0, height - large * 5, width, large * 5);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#14202bb0';
  ctx.lineJoin = 'round';

  // Quellen bei Bedarf auf mehrere Zeilen, getrennt nur zwischen zwei Quellen
  font(small);
  const lines = [''];
  for (const part of credits.split(' · ')) {
    const longer = lines.at(-1) ? `${lines.at(-1)} · ${part}` : part;
    if (lines.at(-1) && ctx.measureText(longer).width > room) lines.push(part);
    else lines[lines.length - 1] = longer;
  }
  ctx.lineWidth = 4;
  let y = height - 22;
  for (const line of lines.reverse()) { text(line, y); y -= small * 1.3; }

  ctx.lineWidth = 6;
  y -= small;
  font(medium);
  text(subtitle, y);
  font(large, 700);
  text(title, y - medium * 1.5);
}
