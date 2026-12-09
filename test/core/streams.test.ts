import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { tolerateClosedTerminal } from '../../src/core/streams.js';

const failure = (code: string) => Object.assign(new Error(code), { code });

describe('tolerateClosedTerminal', () => {
  it('ignores the errors of a closed terminal', () => {
    const stream = new EventEmitter();
    tolerateClosedTerminal(stream);
    for (const code of ['EIO', 'EPIPE', 'ENXIO', 'ERR_STREAM_DESTROYED']) {
      expect(() => stream.emit('error', failure(code))).not.toThrow();
    }
  });

  it('still raises any other error', () => {
    const stream = new EventEmitter();
    tolerateClosedTerminal(stream);
    expect(() => stream.emit('error', failure('ENOSPC'))).toThrow('ENOSPC');
  });
});
