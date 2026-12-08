import type { Ctx } from '../../core/types.js';
import { useScan } from '../hooks/useScan.js';
import { useUi } from '../hooks/useUi.js';
import { MainScreen } from './MainScreen.js';

export function App({ ctx }: { ctx: Ctx }) {
  const scan = useScan(ctx);
  const { state, rows } = useUi(
    scan.items,
    scan.skipped,
    () => scan.refresh(),
    scan.setIncludeSkipped,
  );
  return <MainScreen scan={scan} state={state} rows={rows} />;
}
