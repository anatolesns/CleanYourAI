import { Text } from 'ink';
import { plural, selectionText, truncate } from '../format.js';
import type { Row } from '../state/rows.js';

export function CommandRow({
  command,
  active,
  selection,
  skipped,
  showSkipped,
  width,
}: {
  command: Extract<Row, { kind: 'command' }>['command'];
  active: boolean;
  selection: { count: number; bytes: number };
  skipped: number;
  showSkipped: boolean;
  width: number;
}) {
  const label = {
    clean: `Clean selection (${selectionText(selection)})`,
    'show-skipped': showSkipped ? 'Hide skipped items' : `Show ${plural(skipped, 'skipped item')}`,
    'check-all': 'Check all online again',
  }[command];
  const cursor = `${active ? '>' : ' '}   `;
  // Drawn like the buttons of the dialogs, so it reads as something to press
  return (
    <Text wrap="truncate-end">
      {cursor}
      <Text bold={active} inverse={active}>
        {truncate(`[ ${label} ]`, width - cursor.length)}
      </Text>
    </Text>
  );
}
