import { Text } from 'ink';
import { progressBar, sanitize, truncate } from '../format.js';
import type { Progress } from '../hooks/useOnlineCheck.js';
import { useSpinner } from '../hooks/useSpinner.js';

const BAR_WIDTH = 30;

export function ScanStatus({
  loading,
  progress,
  error,
  width,
}: {
  loading: boolean;
  progress: Progress | null;
  error: string | null;
  width: number;
}) {
  const busy = error === null && (loading || progress !== null);
  const spinner = useSpinner(busy);
  if (error !== null) {
    return (
      <Text bold color="red" wrap="truncate-end">
        {truncate(` ✗ ${sanitize(error)}`, width)}
      </Text>
    );
  }
  if (!busy) return null;
  const line =
    progress === null
      ? ` ${spinner} Scanning your disk…`
      : progress.total === 0
        ? ` ${spinner} Checking remotes…`
        : ` ${spinner} Checking remotes  ${progressBar(progress.done, progress.total, BAR_WIDTH)}  ${progress.done}/${progress.total}`;
  return (
    <Text bold color="cyan" wrap="truncate-end">
      {truncate(line, width)}
    </Text>
  );
}
