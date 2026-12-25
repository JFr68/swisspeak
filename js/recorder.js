// Speichert eine Runde der Drohne als Video. Jedes Bild wird einzeln gerechnet, nicht vom Bildschirm abgefilmt:
// Das Video läuft darum gleichmässig, auch wenn der Computer länger braucht.
const LIBRARY = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/dist/bundles/mediabunny.min.mjs';
const WIDTH = 1920, HEIGHT = 1080, FPS = 30, SECONDS = 36, BITRATE = 12e6;

/** Browser geben den Videoencoder nur auf localhost und https frei, also nicht übers Heimnetz. */
export const canRecord = 'VideoEncoder' in window;

/**
 * title und subtitle stehen unten links, credits (Quellenangaben) am unteren Rand.
 * onProgress erhält den Anteil 0 bis 1. Liefert { blob, extension }.
 */
export async function recordOrbit(pano, { title, subtitle, credits, onProgress, signal }) {
  const media = await import(LIBRARY);
  const size = { width: WIDTH, height: HEIGHT, bitrate: BITRATE };
  const codec = await media.getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8'], size);
  if (!codec) throw new Error('Kein Videoformat verfügbar');
  signal.throwIfAborted();

  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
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
    for await (const layers of pano.orbitFrames({ width: WIDTH, height: HEIGHT, count: SECONDS * FPS, fps: FPS, signal })) {
      for (const layer of layers) ctx.drawImage(layer, 0, 0, WIDTH, HEIGHT);
      drawCaption(ctx, title, subtitle, credits);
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

function drawCaption(ctx, title, subtitle, credits) {
  const text = (string, y, font) => {
    ctx.font = `${font} "Segoe UI", system-ui, sans-serif`;
    ctx.strokeText(string, 36, y, WIDTH - 72);
    ctx.fillText(string, 36, y, WIDTH - 72);
  };
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#14202bb0';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 6;
  text(title, HEIGHT - 104, '700 46px');
  text(subtitle, HEIGHT - 64, '26px');
  ctx.lineWidth = 4;
  text(credits, HEIGHT - 22, '18px');
}
