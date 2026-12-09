// Errors of a terminal that went away (closed window, hangup, broken pipe)
const GONE = new Set(['EIO', 'EPIPE', 'ENXIO', 'ECONNRESET', 'ERR_STREAM_DESTROYED']);

const isGone = (e: unknown): boolean =>
  e instanceof Error && 'code' in e && typeof e.code === 'string' && GONE.has(e.code);

// A closed terminal must not kill the process mid-step: the step finishes and is journaled
export function tolerateClosedTerminal(stream: {
  on(event: 'error', listener: (e: Error) => void): unknown;
}): void {
  stream.on('error', (e) => {
    if (!isGone(e)) throw e;
  });
}
