import { useTerminalRows } from './useTerminalRows.js';
import { useTerminalWidth } from './useTerminalWidth.js';

// Terminal size, and whether it is big enough for the interface (80x16)
export function useFits(): { columns: number; rows: number; fits: boolean; narrow: boolean } {
  const columns = useTerminalWidth();
  const rows = useTerminalRows();
  const narrow = columns < 80;
  return { columns, rows, narrow, fits: !narrow && rows >= 16 };
}
