// Zeichnet die Symbole der PC-App aus Eddies Figur (shared/avatar.ts), ohne Zusatzpakete.
import { writeFileSync } from 'node:fs';
import { DEFAULT_AVATAR } from '../shared/avatar.ts';
import { pngAvatar } from './src/main/icon.ts';

writeFileSync(new URL('./assets/icon.png', import.meta.url), pngAvatar(DEFAULT_AVATAR, 512));
writeFileSync(new URL('./assets/tray.png', import.meta.url), pngAvatar(DEFAULT_AVATAR, 32));
