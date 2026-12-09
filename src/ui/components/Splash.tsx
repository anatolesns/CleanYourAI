import { Box, Text } from 'ink';
import type { Scan } from '../hooks/useScan.js';
import { BIG, MASCOT_COLOR } from '../mascot.js';
import { ScanStatus } from './ScanStatus.js';

export function Splash({
  scan,
  columns,
  rows,
}: {
  scan: Pick<Scan, 'status' | 'progress' | 'error'>;
  columns: number;
  rows: number;
}) {
  // the whole height, so nothing printed before stays in view (one spare line, as elsewhere)
  return (
    <Box
      flexDirection="column"
      width={columns}
      height={rows - 1}
      alignItems="center"
      justifyContent="center"
    >
      {BIG.map((line, i) => (
        <Text key={i} color={MASCOT_COLOR}>
          {line}
        </Text>
      ))}
      <Text> </Text>
      <Text bold>CleanYourAI</Text>
      <ScanStatus
        loading={scan.status === 'loading'}
        progress={scan.progress}
        error={scan.error}
        width={columns - 1}
      />
    </Box>
  );
}
