/** Aussehen: Form, Augen und Farbe von Eddie wählen. Gilt sofort auf allen Geräten. */
import { useState } from 'react';
import { COLORS, EYE_IDS, EYES, SHAPE_IDS, SHAPES, type Avatar } from '../../../shared/avatar.ts';
import { call, errorText } from './api.ts';
import { Eddie, setAvatar, useAvatar } from './figure.tsx';

export function Look() {
  const avatar = useAvatar();
  const [error, setError] = useState<string | null>(null);

  const choose = async (patch: Partial<Avatar>) => {
    const before = avatar;
    const next = { ...avatar, ...patch };
    setAvatar(next);
    try {
      await call('settings.set', { patch: { avatar: next } });
      setError(null);
    } catch (failure) {
      setAvatar(before);
      setError(errorText(failure));
    }
  };

  return (
    <section className="ob-card form look">
      <h3>Aussehen</h3>
      {error && <p className="note danger">{error}</p>}
      <div className="look-preview">
        <Eddie size={96} />
      </div>
      <span className="look-label">Form</span>
      <div className="look-row" role="radiogroup" aria-label="Form">
        {SHAPE_IDS.map((shape) => (
          <button key={shape} className="pick-tile" role="radio" aria-checked={avatar.shape === shape} title={SHAPES[shape].label} aria-label={SHAPES[shape].label} onClick={() => void choose({ shape })}>
            <Eddie size={40} look={{ ...avatar, shape }} />
          </button>
        ))}
      </div>
      <span className="look-label">Augen</span>
      <div className="look-row" role="radiogroup" aria-label="Augen">
        {EYE_IDS.map((eyes) => (
          <button key={eyes} className="pick-tile" role="radio" aria-checked={avatar.eyes === eyes} title={EYES[eyes].label} aria-label={EYES[eyes].label} onClick={() => void choose({ eyes })}>
            <Eddie size={40} look={{ ...avatar, eyes }} />
          </button>
        ))}
      </div>
      <span className="look-label">Farbe</span>
      <div className="look-row" role="radiogroup" aria-label="Farbe">
        {COLORS.map((color) => (
          <button key={color.value} className="swatch" role="radio" aria-checked={avatar.color === color.value} title={color.label} aria-label={color.label} style={{ background: color.value }} onClick={() => void choose({ color: color.value })} />
        ))}
      </div>
    </section>
  );
}
