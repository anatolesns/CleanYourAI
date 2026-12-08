import type { Item, Settings } from '../../core/types.js';
import { suggestRebuildable } from '../../core/rebuildable.js';
import { pushCommand } from '../../verdict/push.js';
import { sanitize } from '../format.js';
import type { Choice } from './reducer.js';

export type MenuEntry =
  | { kind: 'select'; label: string }
  | { kind: 'choose'; label: string; choice: Choice }
  | { kind: 'check-online'; label: string }
  | { kind: 'mark'; label: string; pattern: string }
  | { kind: 'info'; label: string; text: string };

// The entries come from the blockers' remedies; the menu holds no rules of its own
export function menuEntries(item: Item, selected: boolean, settings: Settings): MenuEntry[] {
  const blockers = item.blockers ?? [];
  const having = (remedy: string) => blockers.filter((b) => b.remedies.some((r) => r === remedy));
  const entries: MenuEntry[] = [];
  const selectable = item.group !== undefined && item.group !== 'keep';
  if (selectable) entries.push({ kind: 'select', label: selected ? 'Unselect' : 'Select' });

  const files = having('keep-files').flatMap((b) => b.entries ?? []);
  if (selectable && files.length > 0) {
    const list = files.map(sanitize).join(', ');
    entries.push({
      kind: 'choose',
      label: `Keep these files and select (${list} → quarantine ${settings.quarantineDays} d)`,
      choice: { keepFiles: true },
    });
  }
  const idle = having('ignore-age')[0];
  if (selectable && idle !== undefined) {
    const used = sanitize(idle.text.replace(/ \(threshold.*$/, ''));
    entries.push({
      kind: 'choose',
      label: `Delete anyway and select (${used})`,
      choice: { ignoreAge: true },
    });
  }
  if (having('check-online').length > 0) {
    entries.push({ kind: 'check-online', label: 'Check online' });
  }
  const patterns = new Set(
    having('mark-rebuildable')
      .flatMap((b) => b.entries ?? [])
      .flatMap((e) => suggestRebuildable(e) ?? []),
  );
  for (const pattern of patterns) {
    entries.push({ kind: 'mark', label: `Mark ${sanitize(pattern)} as rebuildable`, pattern });
  }
  const push = pushCommand(item);
  if (having('show-push').length > 0 && push !== null) {
    entries.push({ kind: 'info', label: 'Show push command', text: push });
  }
  const users = having('show-process');
  if (users.length > 0) {
    entries.push({
      kind: 'info',
      label: 'Show processes',
      text: users.map((b) => b.text).join('\n'),
    });
  }
  return entries;
}
