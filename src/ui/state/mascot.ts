import type { Group } from '../../core/types.js';
import type { Antenna, Mood, Pose } from '../mascot.js';
import type { Row } from './rows.js';

const MOODS: Record<Group, Mood> = {
  now: 'neutral',
  soon: 'sleepy',
  decide: 'curious',
  risk: 'worried',
  keep: 'neutral',
};

const SWAY: Antenna[] = ['right', 'up', 'left', 'up'];

export function moodOf(row: Row | undefined): Mood {
  switch (row?.kind) {
    case 'group':
    case 'small':
      return MOODS[row.group];
    case 'item':
      return row.item.group === undefined ? 'neutral' : MOODS[row.item.group];
    default:
      return 'neutral';
  }
}

const BLINK_EVERY = 4000;
const BLINK_FOR = 150;
const JUMP_FOR = 180;
const HAPPY_AFTER_SELECT = 780;
const HAPPY_AFTER_CLEAN = 2000;

// Times in ms; `start` is when the mascot appeared, the other times are the last events
export interface PoseInput {
  mood: Mood;
  checking: boolean;
  now: number;
  start: number;
  selectedAt: number | null;
  cleanedAt: number | null;
}

const period = (checking: boolean): number => (checking ? 400 : 1200);

export function mascotPose(input: PoseInput): Pose {
  const { now, start, selectedAt, cleanedAt } = input;
  const since = (at: number | null) => (at === null ? Infinity : now - at);
  const happy = since(selectedAt) < HAPPY_AFTER_SELECT || since(cleanedAt) < HAPPY_AFTER_CLEAN;
  const step = Math.floor((now - start) / period(input.checking));
  return {
    mood: happy ? 'happy' : input.mood,
    antenna: SWAY[step % SWAY.length] ?? 'right',
    blink: !happy && (now - start) % BLINK_EVERY < BLINK_FOR,
    jump: since(selectedAt) < JUMP_FOR,
  };
}

// The next time the pose can change, so the clock wakes only then
export function nextChange(input: PoseInput): number {
  const { now, start, selectedAt, cleanedAt } = input;
  const p = period(input.checking);
  const phase = (now - start) % BLINK_EVERY;
  const ends = [
    ...(selectedAt === null ? [] : [selectedAt + JUMP_FOR, selectedAt + HAPPY_AFTER_SELECT]),
    ...(cleanedAt === null ? [] : [cleanedAt + HAPPY_AFTER_CLEAN]),
  ].filter((t) => t > now);
  return Math.min(
    start + (Math.floor((now - start) / p) + 1) * p,
    now + (phase < BLINK_FOR ? BLINK_FOR - phase : BLINK_EVERY - phase),
    ...ends,
  );
}
