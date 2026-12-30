/** Die Aufträge zu Programmen und Verbindungen: speichern, ändern, streichen. */
import type { ToolNote } from '../../shared/extensions.ts';
import type { Config } from './config.ts';

/** Ein leerer Auftrag streicht den Eintrag. */
export function saveToolNote(config: Config, input: { kind: unknown; name: unknown; task: unknown }): ToolNote[] {
  const kind = input.kind === 'mcp' ? 'mcp' : 'cli';
  const name = String(input.name ?? '').trim().slice(0, 80);
  if (!name) throw new Error('Welches Programm?');
  const task = String(input.task ?? '').trim().slice(0, 600);
  const rest = config.value.toolNotes.filter((n) => n.kind !== kind || n.name !== name);
  if (task && rest.length >= 40) throw new Error('Mehr als 40 Aufträge merkt sich Eddie nicht. Streich erst einen.');
  return config.update({ toolNotes: task ? [...rest, { kind, name, task }] : rest }).toolNotes;
}
