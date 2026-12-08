import { Box, Text } from 'ink';

// A row of buttons; the active one carries the cursor
export function Buttons({ labels, active }: { labels: string[]; active: number }) {
  return (
    <Box paddingLeft={2} gap={2}>
      {labels.map((label, i) => (
        <Text key={label} bold={i === active} inverse={i === active}>
          {`${i === active ? '>' : ' '} [ ${label} ]`}
        </Text>
      ))}
    </Box>
  );
}
