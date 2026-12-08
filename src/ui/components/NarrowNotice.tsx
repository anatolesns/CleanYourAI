import { Text } from 'ink';

export function NarrowNotice({ narrow }: { narrow: boolean }) {
  return (
    <Text>
      {narrow
        ? 'Please widen the terminal to at least 80 columns'
        : 'Please enlarge the terminal (at least 80x16)'}
    </Text>
  );
}
