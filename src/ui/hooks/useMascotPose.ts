import { useEffect, useRef, useState } from 'react';
import type { Mood, Pose } from '../mascot.js';
import { mascotPose, nextChange } from '../state/mascot.js';

// The mascot's clock: it wakes only when the pose changes, and sleeps while `active` is false
export function useMascotPose(input: {
  active: boolean;
  mood: Mood;
  checking: boolean;
  selected: number;
  cleans: number;
}): Pose {
  const { active, mood, checking, selected, cleans } = input;
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  const [events, setEvents] = useState<{ selectedAt: number | null; cleanedAt: number | null }>({
    selectedAt: null,
    cleanedAt: null,
  });
  const seen = useRef({ selected, cleans });

  useEffect(() => {
    const before = seen.current;
    seen.current = { selected, cleans };
    const t = Date.now();
    if (selected > before.selected) setEvents((e) => ({ ...e, selectedAt: t }));
    if (cleans > before.cleans) setEvents((e) => ({ ...e, cleanedAt: t }));
    setNow(t);
  }, [selected, cleans]);

  const pose = { mood, checking, now, start, ...events };
  const wake = nextChange(pose);
  useEffect(() => {
    if (!active) return;
    // a timer can fire a millisecond early: never wake before `wake`, or the clock stalls
    const timer = setTimeout(
      () => setNow(Math.max(Date.now(), wake)),
      Math.max(0, wake - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [active, wake]);

  return mascotPose(pose);
}
