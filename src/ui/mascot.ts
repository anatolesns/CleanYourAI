export const MASCOT_COLOR = '#ff6ec7';

export const BIG_WIDTH = 15;

export type Mood = 'neutral' | 'sleepy' | 'curious' | 'worried' | 'happy';
export type Antenna = 'left' | 'up' | 'right';

export interface Pose {
  mood: Mood;
  antenna: Antenna;
  blink: boolean;
  jump: boolean;
}

const ANTENNA: Record<Antenna, string> = {
  left: '      ▀▄       ',
  up: '       █       ',
  right: '        ▄▀     ',
};

// brows, eyes, mouth and closed eyes, each 7 columns inside the head
const FACES: Record<Mood, [string, string, string, string]> = {
  neutral: [' ▄   ▄ ', '▀ ▀ ▀ ▀', '   ▀   ', '▀▀▀ ▀▀▀'],
  sleepy: ['▀▀   ▀▀', '▄     ▄', '   ▄   ', '▄     ▄'],
  curious: ['▀▀   ▄▄', '█     █', '  ▀▀▀  ', '▄     ▄'],
  worried: ['▄▀   ▀▄', '█     █', ' ▄▀▀▀▄ ', '▄     ▄'],
  happy: ['▄▀▄ ▄▀▄', '       ', ' ▀▄▄▄▀ ', '       '],
};

// the last line holds only the feet: on the main screen it is drawn into the detail rule
export function drawMascot({ mood, antenna, blink, jump }: Pose): string[] {
  const [brows, eyes, mouth, closed] = FACES[mood];
  const lines = [
    ANTENNA[antenna],
    '   ▗▄▄▄█▄▄▄▖   ',
    '  ▐▀▀▀▀▀▀▀▀▀▌  ',
    `  ▐ ${brows} ▌  `,
    `  ▐ ${blink ? closed : eyes} ▌  `,
    `  ▝▄${mouth}▄▘  `,
    '    ▀▀▀ ▀▀▀    ',
  ];
  // a jump lifts everything one line: the antenna leaves the frame, the feet leave the rule
  return jump ? [...lines.slice(1), ' '.repeat(BIG_WIDTH)] : lines;
}

export const BIG = drawMascot({ mood: 'neutral', antenna: 'right', blink: false, jump: false });
