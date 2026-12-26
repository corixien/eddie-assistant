/** Bilder für den Chat: höchstens 1600 Punkte an der langen Seite, als JPEG in Base64. */
export function jpeg(source: CanvasImageSource, x: number, y: number, width: number, height: number): string {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, x, y, width, height, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85).slice('data:image/jpeg;base64,'.length);
}
