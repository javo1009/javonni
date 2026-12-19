/** Pixel coordinates. The room is cached once at each size; only the sprites need a clock. */
export type Point = { x: number; y: number };
type Brush = CanvasRenderingContext2D;
const ink = "#16192e";
const oak = "#bf775b";
const light = "#ffc284";
const mint = "#82f8d6";
const round = Math.round;

function box(c: Brush, x: number, y: number, w: number, h: number, color: string) {
  c.fillStyle = color;
  c.fillRect(round(x), round(y), w, h);
}

function halo(c: Brush, x: number, y: number, r: number, color: string) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, color.slice(0, 7) + "00");
  c.fillStyle = g;
  c.fillRect(x - r, y - r, 2 * r, 2 * r);
}

function shadow(c: Brush, x: number, y: number, width: number) {
  box(c, x - width, y, width * 2, 5, "#231c3b80");
  box(c, x - width + 3, y - 1, width * 2 - 6, 7, "#231c3b66");
}

function sky(c: Brush, w: number) {
  const left = 65;
  const right = w - left;
  const colors = ["#302a60", "#3d387e", "#574291", "#7557aa", "#9662ae", "#d17ca9", "#ffaba2", "#ffcd97"];
  colors.forEach((color, i) => box(c, left, 8 + 8 * i, right - left, 8, color));
  for (let x = left; x < right; x += 7) {
    const y = 11 + (x * 17) % 24;
    box(c, x, y, 1, 1, "#fff2d5");
    if (x % 5 === 0) {
      box(c, x - 1, y, 3, 1, "#ffebd18c");
      box(c, x, y - 1, 1, 3, "#ffebd18c");
    }
  }
  const panes = Math.max(3, Math.floor((right - left) / 48));
  const moon = round(left + (right - left) * (Math.floor(panes / 4) + 0.5) / panes);
  halo(c, moon, 27, 28, "#ffbc9890");
  for (let i = -9; i <= 9; i++) {
    const dx = round(Math.sqrt(89 - i * i));
    box(c, moon - dx, 27 + i, 2 * dx, 1, i > 4 ? "#ffd391" : "#fff1bd");
  }
  for (let x = left; x < right; x += 43) {
    const y = 32 + (x * 7) % 13;
    box(c, x, y, 27, 2, "#feb4be88");
    box(c, x + 6, y - 2, 12, 2, "#ffc4b678");
    box(c, x + 16, y + 4, 17, 1, "#fedebe77");
  }
  for (const layer of [0, 1]) {
    for (let x = left; x < right; x += 7 + layer * 5) {
      const y = (layer ? 47 : 37) + (x * 13) % 18;
      const color = layer ? "#242b51" : "#554883";
      box(c, x, y, layer ? 12 : 7, 72 - y, color);
      box(c, x + 1, y - 2, 5, 2, color);
      if (x % 3 === 0) {
        box(c, x + 3, y - 9, 1, 8, color);
        box(c, x + 3, y - 9, 1, 1, "#ff837f");
      }
      for (let j = y + 2; j < 70; j += 4) {
        for (let i = x + 1; i < x + (layer ? 11 : 6); i += 4) {
          if ((i + j) % 3) box(c, i, j, 2, 2, (i + j) % 5 ? "#ffce9299" : "#87d5f3b0");
        }
      }
    }
  }
  // Window mullions and the lit edge of the sill.
  for (let i = 0; i <= panes; i++) {
    const x = left + round((right - left) * i / panes);
    box(c, x - 2, 8, 4, 64, ink);
    box(c, x + 1, 9, 1, 60, "#676080");
  }
  box(c, left, 68, right - left, 4, ink);
  box(c, left - 4, 72, right - left + 8, 2, "#ecaa82");
  box(c, left - 4, 74, right - left + 8, 4, "#774458");
}

function plant(c: Brush, x: number, y: number, small = false) {
  const n = small ? 1 : 2;
  shadow(c, x, y - 2, 6 * n);
  for (const [side, h, spread] of [[1, 12, 2], [-1, 9, 5], [1, 8, 5], [-1, 7, 1], [1, 5, 3], [-1, 4, 5]]) {
    for (let j = 0; j < h; j++) {
      const dx = Math.sin(j / h * Math.PI / 2) * spread * side;
      const size = j === h - 1 || j < h / 3 ? 1 : 2;
      const dy = y - (5 + j) * n;
      box(c, x + (dx - size) * n, dy, size * n, n, j < h / 2 ? "#26685b" : "#75c578");
      box(c, x + dx * n, dy, size * n, n, j < h / 2 ? "#174d51" : "#309571");
    }
  }
  box(c, x - 4 * n, y - 5 * n, 8 * n, 5 * n, "#753b43");
  box(c, x - 3 * n, y - 5 * n, 5 * n, 4 * n, "#d47652");
  box(c, x - 5 * n, y - 6 * n, 10 * n, 2 * n, "#ffa865");
}

function library(c: Brush) {
  const spines = ["#9b5eb0", "#f17163", "#e4ae60", "#598abe", "#489f87"];
  box(c, 7, 21, 53, 68, ink);
  box(c, 9, 21, 49, 65, "#82465a");
  for (let y = 35; y <= 81; y += 15) {
    box(c, 12, y - 12, 43, 13, "#342743");
    for (let x = 13; x < 54; x += 4) {
      const h = 6 + (x * y + x) % 5;
      box(c, x, y - h, 3, h, spines[(x + Math.floor(y / 3)) % 5]);
      box(c, x, y - h + 1, 2, 1, "#ffddbb90");
      box(c, x + 2, y - h, 1, h, "#32213d55");
    }
    box(c, 11, y, 45, 1, oak);
  }
  box(c, 6, 19, 55, 3, light);
  box(c, 6, 22, 55, 2, "#854859");
  box(c, 9, 25, 1, 60, oak);
  plant(c, 13, 88, true);
}

function academy(c: Brush, x: number) {
  box(c, x, 20, 53, 38, ink);
  box(c, x + 1, 21, 51, 35, oak);
  box(c, x + 3, 23, 47, 31, "#224655");
  for (let i = 0; i < 4; i++) {
    box(c, x + 6, 28 + i * 4, 15 - i * 2, 1, "#a1cdb8");
    box(c, x + 27 + 4 * i, 41 - i * i, 3, 7 + i * i, i % 2 ? mint : "#ffbc6d");
  }
  box(c, x + 24, 48, 21, 1, "#a1cdb8");
  box(c, x + 6, 52, 6, 2, "#ffebde");
  box(c, x, 55, 53, 1, light);
  // Teacher's table with a pile of textbooks.
  box(c, x + 3, 75, 47, 14, ink);
  box(c, x + 5, 77, 43, 10, oak);
  box(c, x + 11, 80, 31, 9, "#673955");
  box(c, x + 1, 72, 51, 3, light);
  ["#a56799", "#69c1aa", "#fc7760"].forEach((color, i) => {
    box(c, x + 8 + (i % 2) * 2, 69 - i * 3, 13, 3, color);
    box(c, x + 9 + (i % 2) * 2, 70 - i * 3, 12, 1, "#fff0cb");
  });
  plant(c, x + 43, 72, true);
}

function lamp(c: Brush, x: number) {
  box(c, x, 0, 1, 18, ink);
  box(c, x - 3, 17, 7, 4, "#863d4e");
  box(c, x - 6, 20, 13, 4, "#e78048");
  box(c, x - 8, 24, 17, 2, light);
  box(c, x - 4, 26, 9, 2, "#fffbc0");
  halo(c, x, 28, 32, "#ffc85c76");
}

function lounge(c: Brush, y: number) {
  shadow(c, 35, y, 26);
  box(c, 9, y - 22, 51, 23, ink);
  box(c, 11, y - 23, 47, 19, "#356684");
  box(c, 12, y - 23, 45, 2, "#68b3af");
  box(c, 12, y - 11, 45, 7, "#52999c");
  box(c, 34, y - 21, 1, 17, "#244762");
  for (const x of [8, 54]) {
    box(c, x, y - 14, 7, 13, "#2f516e");
    box(c, x, y - 15, 7, 4, "#5aa5a8");
  }
  box(c, 17, y - 20, 10, 9, "#c85958");
  box(c, 18, y - 19, 8, 7, "#f39665");
  // A sleeping ginger cat.
  box(c, 30, y - 14, 19, 6, "#aa5544");
  box(c, 32, y - 16, 15, 6, "#ec9051");
  box(c, 42, y - 20, 2, 5, oak);
  box(c, 49, y - 20, 2, 5, oak);
  box(c, 42, y - 18, 9, 8, "#ffbd75");
  box(c, 43, y - 14, 2, 1, ink);
  box(c, 48, y - 14, 2, 1, ink);
  box(c, 45, y - 12, 3, 2, "#fff2d0");
  for (const dx of [33, 37]) box(c, dx, y - 16, 2, 3, "#b95c40");
  box(c, 28, y - 11, 3, 6, "#ec9051");
  box(c, 28, y - 5, 5, 2, "#ffbd75");
}

function archive(c: Brush, x: number, y: number) {
  shadow(c, x, y, 23);
  box(c, x - 22, y - 22, 44, 24, ink);
  for (const dx of [-20, 1]) {
    for (const dy of [-20, -10]) {
      box(c, x + dx, y + dy, 19, 9, "#53617d");
      box(c, x + dx, y + dy, 19, 1, "#7889a6");
      box(c, x + dx + 6, y + dy + 3, 7, 3, ink);
      box(c, x + dx + 7, y + dy + 3, 5, 2, "#ebdfb7");
    }
  }
  box(c, x - 23, y - 25, 46, 4, "#9295b1");
  box(c, x - 13, y - 36, 15, 12, "#c17d5c");
  box(c, x - 14, y - 36, 17, 3, light);
  box(c, x - 9, y - 31, 6, 3, "#ffe2c3");
  plant(c, x + 13, y - 25, true);
}

export function room(c: Brush, w: number, h: number) {
  box(c, 0, 0, w, h, "#35304d");
  box(c, 0, 7, w, 72, "#65506d");
  for (let x = 0; x < w; x += 9) box(c, x, 7, 1, 70, "#493e60");
  sky(c, w);
  // Staggered floor planks with the windows reflected down the middle.
  for (let y = 85; y < h; y += 9) {
    for (let x = -(y % 4) * 14; x < w; x += 56) {
      box(c, x, y, 55, 8, (x + y) % 3 ? "#8c5259" : "#854957");
      box(c, x + 1, y, 53, 1, "#b46a5d");
      box(c, x + 14 + y % 15, y + 3, 13, 1, "#613d534a");
      box(c, x + 2, y + 2, 1, 1, "#613d53");
    }
  }
  box(c, 0, 85, w, 9, "#24173144");
  halo(c, w / 2, 93, 119, "#ffca7445");
  library(c);
  academy(c, w - 60);
  lamp(c, 66);
  lamp(c, w - 66);
  if (w >= 340) {
    lamp(c, w / 2);
    plant(c, 78, 91);
    plant(c, w - 78, 91);
  }
  // Woven rug, with fringe at the edges.
  const left = w > 350 ? 86 : 70;
  const span = w - left * 2;
  for (let y = 103; y < h - 21; y += 3) box(c, left - 3, y, span + 6, 1, "#f5be8f");
  box(c, left, 100, span, h - 119, "#265268");
  box(c, left + 2, 102, span - 4, h - 123, "#db9c69");
  box(c, left + 3, 103, span - 6, h - 125, "#357081");
  box(c, left + 6, 106, span - 12, h - 131, "#284759");
  for (let y = 110; y < h - 29; y += 6) {
    for (let x = left + 9 + y % 4; x < w - left - 8; x += 9) box(c, x, y, 3, 1, "#356075");
  }
  for (const x of [left + 13, w - left - 14]) {
    for (const y of [113, h - 33]) {
      for (let i = -4; i <= 4; i++) {
        const r = 4 - Math.abs(i);
        box(c, x - r, y + i, 1, 1, "#ce956b");
        box(c, x + r, y + i, 1, 1, "#ce956b");
      }
      box(c, x - 1, y - 1, 3, 3, "#6ba9a1");
    }
  }
  lounge(c, 138);
  archive(c, w - 34, 142);
  if (h > 250) {
    for (let y = 220; y < h - 50; y += 78) {
      plant(c, 19, y);
      plant(c, w - 19, y);
    }
  }
  for (const x of [15, w - 15]) {
    plant(c, x, h - 7);
    plant(c, x < w / 2 ? x + 16 : x - 16, h - 8, true);
  }
  halo(c, 20, 99, 97, "#ffc6752e");
  halo(c, w - 20, 99, 97, "#ffd57c2e");
  const shade = c.createLinearGradient(0, h - 45, 0, h);
  shade.addColorStop(0, "#261f4300");
  shade.addColorStop(1, "#261f4366");
  c.fillStyle = shade;
  c.fillRect(0, h - 45, w, 45);
  box(c, 0, h - 6, w, 6, ink);
  box(c, 0, h - 7, w, 1, "#eda478");
}

// Each character cell occupies one pixel on the source canvas.
const head = [
  "     ########     ",
  "   ##HHHHHHHH##   ",
  "  #HHLHHHHHLLHH#  ",
  " #HHLLLLHHHHHLHH# ",
  " #HHHHHHHHHHHHHH# ",
  "#HHHhhHHHHHhhHHHH#",
  "#HHhFFhhHHhFFhHHH#",
  "#HhFFSSShhFFFFhHH#",
  "#hhFFFFFFFFFFFFhh#",
  "#EhF##FFFFFF##FhE#",
  "#EhF##FFFFFF##FhE#",
  "#EhF##FFFFFF##FhE#",
  " ##FRRFFFFFFRRF## ",
  "  #FFFFFFFFFFFF#  ",
  "   #SFFFFFFFFS#   ",
  "    ##SSSSSS##    ",
  "      ######      ",
];
const palettes = [
  ["#347594", "#5cbabd", "#f9bd8c", "#df8866", mint],
  ["#84435b", "#d37673", "#e69b62", "#ad5748", "#ffa09a"],
  ["#7c5995", "#b994d8", "#ffcda5", "#dd8e70", "#ccafff"],
  ["#453051", "#78556b", "#b56d52", "#8a4a48", "#ffd377"],
  ["#ae5f4a", "#ffc46f", "#ffd1a0", "#da886d", "#9bbafa"],
];

export function person(c: Brush, p: Point, index: number, tick: number, walking: boolean) {
  const x = round(p.x);
  const stride = walking && tick % 4 < 2;
  const y = round(p.y) - (stride ? 1 : 0);
  const [H, L, F, S, E] = palettes[index % palettes.length];
  const colors: Record<string, string> = { "#": ink, H, L, F, S, E, R: "#e97c6f", h: "#302443" };
  if (walking) shadow(c, x, y - 2, 8);
  box(c, x - 6, y - 5, 5, stride ? 4 : 6, ink);
  box(c, x + 1, y - 5, 5, stride ? 6 : 4, ink);
  box(c, x - 7, y - 12, 14, 9, ink);
  box(c, x - 6, y - 11, 12, 5, E);
  box(c, x - 4, y - 8, 8, 4, H);
  box(c, x - 1, y - 9, 2, 4, "#fff1ca");
  box(c, x - 8, y - 7, 3, 3, F);
  box(c, x + 5, y - 7, 3, 3, F);
  const blink = tick > 0 && (tick + index * 5) % 48 < 2;
  const top = y - 25 - ((tick + index) % 16 >= 9 ? 1 : 0);
  head.forEach((line, j) => {
    for (let i = 0; i < line.length; i++) {
      const key = line[i];
      if (key === " ") continue;
      const closed = blink && j >= 9 && j < 11 && i > 3 && i < 14;
      box(c, x - 9 + i, top + j, 1, 1, closed ? F : colors[key]);
    }
  });
  if (index > 0 && index % 3 === 1) {
    // Spectacles.
    for (const side of [-4, 4]) {
      box(c, x + side - 3, top + 8, 6, 1, ink);
      box(c, x + side - 3, top + 12, 6, 1, ink);
      box(c, x + side - 3, top + 9, 1, 3, ink);
      box(c, x + side + 2, top + 9, 1, 3, ink);
    }
    box(c, x - 1, top + 9, 2, 1, ink);
  }
  if (index > 0 && index % 3 === 2) {
    // A pair of noise-cancelling headphones.
    box(c, x - 6, top - 1, 12, 2, E);
    for (const side of [-1, 1]) {
      box(c, x + side * 8 - 1, top + 3, 2, 6, E);
      box(c, x + side * 9 - 2, top + 8, 4, 6, ink);
      box(c, x + side * 9 - 1, top + 9, 2, 4, E);
    }
  }
  if (!index) {
    box(c, x - 5, top - 3, 10, 4, "#ffbd50");
    for (const nx of [-5, -1, 3]) box(c, x + nx, top - 5, 2, 3, "#fff1a8");
    box(c, x - 1, top - 2, 2, 2, "#d76656");
    box(c, x - 5, top + 1, 10, 1, "#a95146");
  }
}

/** The avatar sits behind the near edge, so the monitor can occlude their hands. */
export function desk(c: Brush, { x, y }: Point, selected: boolean, busy: boolean, tick: number, away: boolean, index: number) {
  shadow(c, x, y + 3, 30);
  for (const dx of [-24, 17]) {
    box(c, x + dx, y - 9, 7, 15, ink);
    box(c, x + dx + 1, y - 6, 4, 11, "#854951");
  }
  box(c, x - 27, y - 11, 54, 10, ink);
  box(c, x - 26, y - 10, 52, 6, "#be7858");
  box(c, x - 26, y - 5, 52, 1, light);
  box(c, x - 26, y - 4, 52, 2, "#904c4f");
  box(c, x - 9, y - 25, 18, 15, ink);
  box(c, x - 8, y - 24, 16, 14, "#536d93");
  if (!away) person(c, { x, y: y - 9 }, index, tick, false);
  box(c, x - 23, y - 23, 18, 14, ink);
  box(c, x - 22, y - 22, 16, 11, "#345070");
  box(c, x - 21, y - 21, 14, 9, "#142c4a");
  box(c, x - 19, y - 19, 6, 1, mint);
  box(c, x - 18, y - 17, busy ? 4 + tick % 8 : 4, 1, "#8cabdb");
  box(c, x - 17, y - 15, busy ? 3 + tick % 4 : 2, 1, "#ffbc84");
  box(c, x - 16, y - 10, 4, 3, ink);
  box(c, x - 19, y - 8, 10, 2, ink);
  if (busy) {
    halo(c, x - 14, y - 15, 21, "#4af9ff50");
    if (!away) box(c, x + 5, y - 12 + tick % 3, 3, 3, "#ffb876");
  }
  box(c, x - 5, y - 9, 13, 3, "#f3c695");
  for (let dx = -4; dx <= 6; dx += 2) box(c, x + dx, y - 8, 1, 1, ink);
  box(c, x + 16, y - 14, 6, 5, "#ffefc7");
  box(c, x + 22, y - 13, 2, 3, "#f5c496");
  box(c, x + 17, y - 14, 4, 1, "#743d51");
  if (tick) box(c, x + 18 + tick % 3, y - 16 - tick % 8, 1, 3, "#ffefd574");
  if (selected) {
    for (const sign of [-1, 1]) {
      box(c, x + 30 * sign, y + 1, 2, 7, mint);
      box(c, x + (sign < 0 ? -30 : 24), y + 6, 8, 2, mint);
    }
  }
}

export function envelope(c: Brush, from: Point, to: Point, progress: number) {
  function path(t: number) {
    return {
      x: round(from.x + (to.x - from.x) * t),
      y: round(from.y + (to.y - from.y) * t - 18 - Math.sin(t * Math.PI) * 25),
    };
  }
  for (let i = 1; i < 16; i++) {
    const { x, y } = path(i / 16);
    box(c, x, y, 2, 2, mint);
  }
  const { x, y } = path(progress);
  halo(c, x, y, 14, "#99ffff80");
  box(c, x - 6, y - 4, 13, 9, ink);
  box(c, x - 5, y - 3, 11, 7, "#fff6d6");
  for (let i = 0; i < 5; i++) {
    box(c, x + i, y - (i >> 1), 1, 1, "#b06b56");
    box(c, x - i, y - (i >> 1), 1, 1, "#b06b56");
  }
}
