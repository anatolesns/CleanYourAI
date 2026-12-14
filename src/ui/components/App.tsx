import type { Ctx } from '../../core/types.js';
import { useScan } from '../hooks/useScan.js';
import { useMascotPose } from '../hooks/useMascotPose.js';
import { useUi } from '../hooks/useUi.js';
import { moodOf } from '../state/mascot.js';
import { ActionMenu } from './ActionMenu.js';
import { CleanScreen } from './CleanScreen.js';
import { MainScreen } from './MainScreen.js';

// `forceExit` leaves the program after a second interrupt during a clean
export function App({
  ctx,
  forceExit,
}: {
  ctx: Ctx;
  forceExit: (code: number, text: string) => void;
}) {
  const scan = useScan(ctx);
  const { state, rows, dispatch } = useUi(
    scan.items,
    scan.skipped,
    () => void scan.refresh(),
    scan.setIncludeSkipped,
  );
  const { screen } = state;
  // kept here, above the screens, so a clean that just ended is still seen on return
  const pose = useMascotPose({
    active: screen.name === 'main',
    mood: moodOf(rows[state.cursor]),
    checking: scan.progress !== null || scan.status === 'loading',
    selected: Object.keys(state.selected).length,
    cleans: state.cleans,
  });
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
  if (screen.name === 'clean') {
    return (
      <CleanScreen
        ctx={ctx}
        items={scan.items}
        selected={state.selected}
        scanning={scan.progress !== null}
        onClose={(cleaned) => {
          dispatch({ type: 'cleanClosed', cleaned });
          if (cleaned) scan.rescan();
        }}
        forceExit={forceExit}
      />
    );
  }
  return <MainScreen scan={scan} state={state} rows={rows} pose={pose} />;
}
