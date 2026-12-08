import type { Ctx } from '../../core/types.js';
import { useScan } from '../hooks/useScan.js';
import { useUi } from '../hooks/useUi.js';
import { ActionMenu } from './ActionMenu.js';
import { MainScreen } from './MainScreen.js';

export function App({ ctx }: { ctx: Ctx }) {
  const scan = useScan(ctx);
  const { state, rows, dispatch } = useUi(
    scan.items,
    scan.skipped,
    () => void scan.refresh(),
    scan.setIncludeSkipped,
  );
  const { screen } = state;
  const opened = screen.name === 'menu' ? scan.items.find((i) => i.id === screen.id) : undefined;
  if (opened !== undefined) {
    return (
      <ActionMenu
        key={opened.id}
        ctx={ctx}
        item={opened}
        selected={opened.id in state.selected}
        refresh={scan.refresh}
        dispatch={dispatch}
      />
    );
  }
  return <MainScreen scan={scan} state={state} rows={rows} />;
}
