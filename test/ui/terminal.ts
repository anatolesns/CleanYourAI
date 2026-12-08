import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { render } from 'ink';
import type { ReactElement } from 'react';

// A terminal whose size can change, which ink-testing-library does not offer
export function mountInTerminal(tree: ReactElement, size: { columns: number; rows: number }) {
  const stdout = Object.assign(new EventEmitter(), {
    ...size,
    frames: [] as string[],
    write(frame: string) {
      this.frames.push(frame);
    },
  });
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => undefined,
    ref: () => undefined,
    unref: () => undefined,
  });
  // Ink wants tty streams; these fakes carry the parts it uses
  const app = render(tree, {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    debug: true,
    patchConsole: false,
    exitOnCtrlC: false,
  });
  return {
    frame: () => stdout.frames.at(-1) ?? '',
    resize(columns: number, rows: number) {
      stdout.columns = columns;
      stdout.rows = rows;
      stdout.emit('resize');
    },
    async press(...keys: string[]) {
      for (const key of keys) {
        stdin.write(key);
        await new Promise((r) => setTimeout(r, 25));
      }
    },
    rerender: (next: ReactElement) => app.rerender(next),
    unmount: () => app.unmount(),
  };
}
