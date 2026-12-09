import { Text } from 'ink';
import { MASCOT_COLOR } from '../mascot.js';

// Rule characters stay dim like the rule they continue; the robot is pink
export function MascotLine({ line }: { line: string }) {
  return (
    <Text>
      {(line.match(/─+|[^─]+/g) ?? []).map((run, i) =>
        run.startsWith('─') ? (
          <Text key={i} dimColor>
            {run}
          </Text>
        ) : (
          <Text key={i} color={MASCOT_COLOR}>
            {run}
          </Text>
        ),
      )}
    </Text>
  );
}
