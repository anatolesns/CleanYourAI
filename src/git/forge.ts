import type { Runner } from '../core/types.js';

export type ForgeState = 'open' | 'merged' | 'closed' | 'none' | 'unknown';

export interface ForgeStatus {
  forge: 'github' | 'gitlab' | null;
  state: ForgeState;
  ref: string | null;
  url: string | null;
}

const TIMEOUT_MS = 15_000;
const RANK: ForgeState[] = ['open', 'merged', 'closed'];

export function parseRemote(url: string): { host: string; path: string } | null {
  const m =
    /^[\w.-]+@([^:/\s]+):(?!\d+\/)(.+)$/.exec(url) ??
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^:/\s]+)(?::\d+)?\/(.+)$/.exec(url);
  if (!m?.[1] || !m[2]) return null;
  const path = m[2].replace(/\/+$/, '').replace(/\.git$/, '');
  return path === '' ? null : { host: m[1], path };
}

const unknown = (forge: ForgeStatus['forge']): ForgeStatus => ({
  forge,
  state: 'unknown',
  ref: null,
  url: null,
});

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const asString = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function entryState(raw: unknown): ForgeState | null {
  switch (asString(raw)?.toLowerCase()) {
    case 'open':
    case 'opened':
      return 'open';
    case 'merged':
      return 'merged';
    case 'closed':
    case 'locked':
      return 'closed';
    default:
      return null;
  }
}

export async function forgeStatus(
  run: Runner,
  remoteUrl: string | null,
  branch: string | null,
): Promise<ForgeStatus> {
  const remote = remoteUrl === null ? null : parseRemote(remoteUrl);
  if (remote === null) return unknown(null);
  const github = remote.host === 'github.com';
  const forge = github ? 'github' : 'gitlab';
  if (branch === null) return unknown(forge);

  const res = github
    ? await run(
        'gh',
        [
          'pr',
          'list',
          '--repo',
          remote.path,
          '--head',
          branch,
          '--state',
          'all',
          '--json',
          'number,state,url',
          '--limit',
          '5',
        ],
        { timeoutMs: TIMEOUT_MS, env: { GH_PROMPT_DISABLED: '1' } },
      )
    : await run(
        'glab',
        [
          'mr',
          'list',
          '-R',
          `https://${remote.host}/${remote.path}`,
          '--source-branch',
          branch,
          '--all',
          '--output',
          'json',
        ],
        { timeoutMs: TIMEOUT_MS, env: { GLAB_NO_PROMPT: '1' } },
      );
  if (res.missing || res.timedOut || res.code !== 0) return unknown(forge);

  let data: unknown;
  try {
    data = JSON.parse(res.stdout);
  } catch {
    return unknown(forge);
  }
  if (!Array.isArray(data)) return unknown(forge);

  let best: { state: ForgeState; entry: Record<string, unknown> } | null = null;
  for (const entry of data) {
    if (!isRecord(entry)) continue;
    const state = entryState(entry.state);
    if (state === null) continue;
    if (best === null || RANK.indexOf(state) < RANK.indexOf(best.state)) best = { state, entry };
  }
  if (best === null)
    return data.length === 0 ? { ...unknown(forge), state: 'none' } : unknown(forge);

  const num = github ? best.entry.number : best.entry.iid;
  return {
    forge,
    state: best.state,
    ref: typeof num === 'number' ? `${github ? '#' : '!'}${num}` : null,
    url: asString(github ? best.entry.url : best.entry.web_url),
  };
}
