// Axonometric office. Furniture, people and partitions share floor coordinates.
// Static architecture is cached offscreen, so animation only repaints the staff layer.
export type Point = { x: number; y: number };
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
const W = 1000;
const slope = 0.08;
const skew = 0.42;
const rise = 0.63;

export function floorPlan(count: number) {
  const extra = Math.max(0, Math.ceil((count - 4) / 3));
  const depth = 508 + extra * 246;
  const width = 1240;
  const height = Math.round(265 + depth * rise);
  // Additional floors extend downward while retaining the same navigation aisles.
  const project = ({ x, y }: Point, z = 0) => ({
    x: 224 + x - skew * Math.min(y, 508),
    y: 153 + slope * x + y * rise - z,
  });
  const seats = Array.from({ length: 4 + extra * 3 }, (_, i) => {
    if (i === 0) return { x: 500, y: 114 };
    const row = Math.floor((i - 1) / 3);
    const col = (i - 1) % 3;
    return { x: 330 + col * 170, y: 345 + row * 246 };
  });
  return { width, height, depth, project, seats };
}
type Plan = ReturnType<typeof floorPlan>;

function draw(c: Ctx, plan: Plan) {
  const pt = (x: number, y: number, z = 0) => plan.project({ x, y }, z);
  function poly(points: Point[], paint: Paint, stroke?: string) {
    c.beginPath();
    for (const p of points) c.lineTo(p.x, p.y);
    c.closePath();
    c.fillStyle = paint;
    c.fill();
    if (stroke) {
      c.lineWidth = 0.7;
      c.strokeStyle = stroke;
      c.stroke();
    }
  }
  function gradient(p: Point, q: Point, a: string, b: string) {
    const g = c.createLinearGradient(p.x, p.y, q.x, q.y);
    g.addColorStop(0, a);
    g.addColorStop(1, b);
    return g;
  }
  function plane(x: number, y: number, z: number, w: number, d: number, fill: Paint, line?: string) {
    poly([pt(x, y, z), pt(x + w, y, z), pt(x + w, y + d, z), pt(x, y + d, z)], fill, line);
  }
  function front(x: number, y: number, z: number, w: number, h: number, fill: Paint) {
    poly([pt(x, y, z), pt(x + w, y, z), pt(x + w, y, z + h), pt(x, y, z + h)], fill);
  }
  function side(x: number, y: number, z: number, d: number, h: number, fill: Paint) {
    poly([pt(x, y, z), pt(x, y + d, z), pt(x, y + d, z + h), pt(x, y, z + h)], fill);
  }
  function box(
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    h: number,
    cap: Paint,
    face: Paint,
    edge = "#28323c",
  ) {
    side(x + w, y, z, d, h, edge);
    front(x, y + d, z, w, h, face);
    plane(x, y, z + h, w, d, cap);
  }
  function oval(p: Point, w: number, h: number, fill: Paint, rotation = 0) {
    c.beginPath();
    c.ellipse(p.x, p.y, w, h, rotation, 0, Math.PI * 2);
    c.fillStyle = fill;
    c.fill();
  }
  function shadow(x: number, y: number, w: number, d: number) {
    const p = pt(x, y);
    c.save();
    c.translate(p.x, p.y);
    c.transform(1, slope, 0, 1, 0, 0);
    c.scale(w, d);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, "#111d29a8");
    g.addColorStop(1, "#15212a00");
    oval({ x: 0, y: 0 }, 1, 1, g);
    c.restore();
  }
  function plant(x: number, y: number, size = 1) {
    shadow(x, y, 32 * size, 15 * size);
    const p = pt(x, y);
    c.save();
    c.translate(p.x, p.y);
    c.scale(size, size);
    const pot = c.createLinearGradient(-15, 0, 15, 0);
    pot.addColorStop(0, "#aba69c");
    pot.addColorStop(0.35, "#f4eee4");
    pot.addColorStop(1, "#827e79");
    oval({ x: 0, y: 0 }, 12, 5, pot);
    poly(
      [
        { x: -15, y: -23 },
        { x: 15, y: -23 },
        { x: 12, y: 0 },
        { x: -12, y: 0 },
      ],
      pot,
    );
    oval({ x: 0, y: -23 }, 15, 6, "#f3ead7");
    oval({ x: 0, y: -23 }, 13, 5, "#453e37");
    for (let i = 0; i < 24; i++) {
      const a = i * 2.4;
      const leaf = { x: Math.cos(a) * (7 + i * 0.66), y: -52 + Math.sin(a) * 14 + i * 0.28 };
      const color = ["#1a5146", "#367962", "#649575", "#497f54", "#799d62"][i % 5];
      c.beginPath();
      c.moveTo(0, -22);
      c.quadraticCurveTo(leaf.x * 0.4, leaf.y - 9, leaf.x, leaf.y);
      c.strokeStyle = "#285c44";
      c.lineWidth = 1.6;
      c.stroke();
      oval(leaf, 5, 12, color, -Math.cos(a) * 1.2);
    }
    c.restore();
  }
  function chair(x: number, y: number, z = 0) {
    shadow(x, y, 28, 16);
    box(x - 3, y - 3, z, 6, 6, 19, "#9badb1", "#596871");
    box(x - 15, y - 13, z + 16, 30, 27, 6, "#435461", "#1c2d37");
    box(x - 15, y + 10, z + 16, 30, 5, 29, "#607480", "#233440");
    for (let i = 0; i < 6; i++) front(x - 12, y + 15, z + 22 + i * 3, 24, 1, "#405361");
  }
  return { pt, poly, gradient, plane, box, front, side, oval, shadow, plant, chair };
}

export function room(c: Ctx, plan: Plan) {
  const { width, height, depth } = plan;
  const { pt, plane, box, front, side, oval, gradient, shadow, plant, chair } = draw(c, plan);
  const backdrop = gradient(pt(0, 0, 160), pt(0, depth), "#243645", "#0b151f");
  c.fillStyle = backdrop;
  c.fillRect(0, 0, width, height);
  // Diagram grid outside the floor plate.
  for (let i = 0; i < width; i += 20)
    for (let j = 0; j < height; j += 20) {
      c.fillStyle = "#a2cbe423";
      c.fillRect(i, j, 1.3, 1.3);
    }
  c.save();
  c.shadowBlur = 32;
  c.shadowOffsetY = 12;
  c.shadowColor = "#030a13aa";
  box(0, 0, -16, W, depth, 16, "#abb3b2", "#3b525f", "#293e4b");
  c.restore();
  for (let y = 0; y < depth; y += 50)
    for (let x = 0; x < W; x += 50) {
      plane(
        x,
        y,
        0,
        50,
        Math.min(50, depth - y),
        ["#bcc1c0", "#b8bfbe", "#bfc3c1"][(x / 50 + y / 50) % 3],
        "#9ca5a666",
      );
    }
  plane(0, 0, 0, W, depth, gradient(pt(120, 0), pt(500, depth), "#eff6f43a", "#23374c49"));
  // Full height glazing with a layered skyline behind the mullions.
  front(0, 0, 0, W, 138, gradient(pt(0, 0, 138), pt(0, 0, -50), "#e1e9e6", "#92b0c1"));
  for (let pass = 0; pass < 2; pass++) {
    for (let x = 0; x < W - 20; x += 29 + pass * 13) {
      const h = 33 + Math.abs(Math.sin(x * 0.39 + pass * 6.2)) * (65 - pass * 30);
      const w = 25 + pass * 10;
      front(x, 0, 0, w, h, pass ? "#718f9f" : "#96acb6");
      for (let i = 4; i < w - 3; i += 6)
        for (let j = 8; j < h - 4; j += 8) {
          front(x + i, 0, j, 3, 4, (i + x + j) % 7 === 0 ? "#f4dfb5" : "#d5e4e859");
        }
    }
  }
  for (let x = 0; x < W; x += 50) {
    front(x, 0, 0, 50, 138, gradient(pt(x, 0, 135), pt(x + 50, 0), "#f6fdff42", "#4f85a75c"));
    box(x, 0, 0, 3, 4, 139, "#bdcfd6", "#3d5866");
    plane(x, 0, 1, 3, 100, "#435c6d21");
  }
  box(0, 0, 137, W, 6, 4, "#96a4a8", "#3c515e");
  box(0, 0, 0, W, 10, 8, "#ecede9", "#52606b");
  // Reception wall in walnut, with a brushed-metal wordmark.
  box(365, 0, 0, 270, 12, 136, "#c0a48a", "#77513c");
  for (let x = 367; x < 634; x += 7) front(x, 12, 0, 4, 136, "#af8565");
  box(390, 12, 48, 220, 4, 70, "#63707a", "#233441");
  front(392, 16, 46, 217, 2, "#ffe7b8");
  const logo = pt(500, 16, 77);
  c.save();
  c.translate(logo.x, logo.y);
  c.transform(1, slope, 0, 1, 0, 0);
  c.font = "600 19px Arial";
  c.textAlign = "center";
  c.fillStyle = "#f4efe4";
  c.fillText("A S C E N T", 0, 0);
  c.restore();
  // Two flanking rooms. Glass partitions have a door at the central aisle.
  box(0, 0, 0, 7, depth, 113, "#8298a1", "#364555", "#405660");
  for (let y = 0; y < depth - 26; y += 27) side(7, y, 0, 2, 112, "#263c48");
  function glass(x: number, y: number, length: number) {
    side(x, y, 0, length, 100, gradient(pt(x, y, 100), pt(x, y + length), "#c1f6fd4a", "#417c912e"));
    side(x, y, 48, length, 8, "#edffff70");
    for (const d of [0, length / 2, length]) box(x, y + d, 0, 3, 3, 101, "#829ba7", "#425865");
    box(x, y, 100, 3, length, 2, "#d0e3eb", "#71838d");
  }
  // Library and archives.
  box(10, 10, 0, 192, 21, 114, "#c8a37e", "#382d29");
  for (let i = 3; i >= 0; i--) {
    for (let j = 0; j < 29; j++) {
      const x = 16 + j * 6.2;
      const h = 12 + ((i * 15 + j * 17) % 9);
      front(x, 31, 6 + i * 27, 5, h, ["#7e9299", "#957453", "#c5b99d", "#46535e", "#b9c4c1"][(i * 9 + j * j) % 5]);
      front(x, 31, 9 + i * 27, 5, 1, "#eee3cd70");
    }
    box(10, 30, 4 + i * 27, 192, 2, 3, "#bd966d", "#8a6346");
  }
  for (const x of [10, 74, 137, 199]) box(x, 10, 0, 4, 23, 114, "#ba9678", "#bd936e");
  shadow(112, 138, 102, 54);
  plane(27, 89, 1, 170, 112, "#6c7f80");
  for (const y of [100, 177]) {
    box(40, y, 3, 140, 26, 19, "#b9a084", "#816954");
    box(40, y === 100 ? y : y + 22, 21, 140, 6, 19, "#c7ab8a", "#907457");
    for (let j = 0; j < 3; j++) box(42 + j * 46, y + 5, 20, 44, 18, 4, "#d1b795", "#a88f71");
  }
  box(72, 135, 3, 74, 29, 17, "#f1ede3", "#a7a49b");
  plane(87, 137, 21, 20, 15, "#495d6c");
  plant(36, 64);
  glass(219, 4, 158);
  // Boardroom with a presentation screen and six chairs.
  box(784, 7, 0, 210, 9, 122, "#697987", "#3e515b");
  box(812, 16, 43, 148, 4, 70, "#121e27", "#102534");
  for (let i = 0; i < 14; i++)
    front(821 + i * 9, 20, 53, 6, 6 + ((i * 17) % 22) + i * 1.9, i > 9 ? "#8be6d2" : "#437a93");
  front(822, 20, 100, 55, 3, "#d0e0e6");
  front(822, 20, 94, 26, 2, "#6d95a2");
  for (let j = 0; j < 3; j++) chair(820 + j * 61, 96);
  shadow(882, 137, 139, 65);
  for (const x of [828, 933]) box(x, 116, 0, 8, 43, 36, "#64747a", "#34434d");
  box(793, 101, 36, 182, 67, 5, "#e3c6a0", "#98755a");
  for (let j = 0; j < 3; j++) {
    plane(817 + j * 60, 110, 42, 18, 12, "#52606b");
    plane(817 + j * 60, 147, 42, 18, 12, "#f4f4ee");
    chair(820 + j * 61, 181);
  }
  plant(975, 54, 0.85);
  glass(775, 4, 155);
  // Muted carpet and daylight falling across the operations floor.
  plane(241, 35, 1, 518, depth - 57, "#596975", "#8e9fa5");
  for (let y = 38; y < depth - 32; y += 8) plane(243, y, 1, 514, 1, "#1b28321e");
  for (let x = 260; x < 760; x += 86) plane(x, 37, 1, 38, depth - 62, "#effbff08");
  for (const x of [269, 731]) plant(x, 79, 1.12);
  for (let y = 260; y < depth - 100; y += 296) {
    box(16, y, 0, 178, 40, 43, "#c49e78", "#65503e");
    for (let x = 17; x < 190; x += 30) front(x, y + 40, 0, 1, 43, "#332d2b");
    box(36, y + 4, 43, 31, 26, 29, "#48545a", "#1c2d39");
    front(40, y + 30, 62, 23, 3, "#89cbd2");
    plant(170, y + 16, 0.54);
    box(798, y, 0, 186, 32, 42, "#d9d9d2", "#637079");
    for (let x = 801; x < 982; x += 36) {
      front(x, y + 32, 2, 33, 38, "#455464");
      front(x + 10, y + 32, 31, 12, 2, "#a7bac1");
    }
    plant(815, y + 15, 0.5);
    box(924, y + 4, 42, 40, 24, 18, "#eeeae1", "#abb4b5");
    front(929, y + 28, 47, 30, 5, "#283844");
  }
  // Lounge, planting and balustrade along the front edge.
  for (const x of [36, 802]) {
    const y = depth - 123;
    plane(x - 8, y - 15, 1, 177, 117, "#7b8587");
    shadow(x + 75, y + 26, 102, 45);
    box(x, y, 2, 158, 42, 20, "#537880", "#27444e");
    box(x, y, 21, 158, 9, 25, "#688b90", "#426670");
    for (let j = 0; j < 3; j++) box(x + 8 + j * 48, y + 10, 20, 46, 30, 5, "#658a90", "#3d666e");
    for (const a of [0, 151]) box(x + a, y + 3, 20, 7, 39, 16, "#577b81", "#355562");
    shadow(x + 80, y + 73, 48, 18);
    oval(pt(x + 80, y + 73, 15), 41, 15, "#72604d");
    oval(pt(x + 80, y + 73, 19), 41, 15, "#d5b390");
    plane(x + 70, y + 65, 20, 24, 14, "#ecede8");
    plant(x + 150, y + 82, 0.92);
  }
  for (let y = 305; y < depth - 144; y += 296) {
    glass(219, y, 65);
    glass(775, y, 65);
  }
  for (const x of [258, 742]) plant(x, depth - 38, 1.12);
  plane(0, depth - 4, 2, W, 4, "#96acb0");
  front(3, depth, 0, 994, 22, "#aac6d062");
  box(0, depth - 3, 22, W, 3, 2, "#eff6ee", "#7c8889");
}

export function person(c: Ctx, p: Point, index: number, moving: boolean, phase: number) {
  c.save();
  c.translate(p.x, p.y);
  const jacket = ["#20334a", "#484d57", "#305864", "#64534e", "#39485d"][index % 5];
  const skin = ["#bc8363", "#e0ab88", "#865440", "#d49d76"][index % 4];
  const hair = ["#29272a", "#43312d", "#272326", "#6f5648", "#c6b08e"][index % 5];
  function limb(x: number, y: number, a: number, b: number, w: number, color: string) {
    c.strokeStyle = color;
    c.lineWidth = w;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(a, b);
    c.stroke();
  }
  function oval(x: number, y: number, w: number, h: number, color: string) {
    c.fillStyle = color;
    c.beginPath();
    c.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
    c.fill();
  }
  const step = moving ? Math.sin(phase) * 7 : 0;
  if (moving) oval(0, 0, 17, 5, "#17283142");
  for (const sign of [-1, 1]) {
    limb(sign * 6, -30, sign * (6 + step), -4, 8, jacket);
    limb(sign * (6 + step), -4, sign * (6 + step) - 4, -3, 5, "#15232f");
    limb(sign * 11, -50, sign * (16 + step * 0.3), moving ? -31 : -54, 7, jacket);
    oval(sign * (16 + step * 0.3), moving ? -29 : -56, 3, 3, skin);
  }
  limb(0, -49, 0, -31, 23, jacket);
  limb(-9, -52, 9, -52, 10, jacket);
  limb(0, -57, 0, -55, 11, "#e2e9ee");
  oval(0, -65, 9, 11, skin);
  oval(1, -68, 9, 9, hair);
  oval(0, -64, 8, 6, hair);
  if (index % 3 === 1) oval(6, -62, 6, 8, hair);
  c.restore();
}

export function workstation(
  c: Ctx,
  plan: Plan,
  seat: Point,
  index: number,
  active: boolean,
  selected: boolean,
  away: boolean,
  phase: number,
) {
  const { pt, shadow, box, front, plane, oval, gradient } = draw(c, plan);
  const { x, y } = seat;
  const w = index === 0 ? 158 : 135;
  shadow(x, y + 17, w * 0.83, 50);
  if (selected) plane(x - w / 2 - 6, y - 32, 2, w + 12, 108, "#94f3da14", "#86d4cf");
  for (const dx of [-w / 2 + 6, w / 2 - 12]) box(x + dx, y - 21, 2, 6, 44, 35, "#5c6567", "#202d37");
  box(
    x - w / 2,
    y - 28,
    37,
    w,
    55,
    5,
    index === 0 ? "#c09c7a" : "#dbd6ca",
    index === 0 ? "#865f43" : "#a8a59e",
    "#887d73",
  );
  for (const k of [-1, 1]) {
    const u = x + k * 23;
    plane(u - 10, y - 13, 43, 20, 11, "#7b8687");
    box(u - 2, y - 9, 43, 4, 3, 10, "#acb7b8", "#44545d");
    box(u - 22, y - 13, 50, 44, 3, 28, "#4b5b61", "#17242f");
    front(
      u - 20,
      y - 10,
      52,
      40,
      24,
      gradient(pt(u, y, 76), pt(u, y, 52), active ? "#1c888a" : "#204056", "#162d39"),
    );
    if (phase < 0) continue;
    for (let j = 0; j < 5; j++) {
      const n = active ? Math.floor(phase + j) % 5 : 0;
      if (k < 0)
        front(u - 17, y - 10, 71 - j * 4, 9 + ((j * 21 + n * 3) % 24), 1.6, j % 2 ? "#7899ad" : "#8ecbcb");
      else front(u - 17 + j * 7, y - 10, 55, 4, 4 + ((j * 8 + n) % 14), active ? "#83edcb" : "#6892a9");
    }
  }
  plane(x - 17, y + 8, 43, 32, 11, "#52616a");
  for (let j = 0; j < 3; j++) plane(x - 16, y + 10 + j * 3, 44, 29, 1, "#819099");
  plane(x - w / 2 + 6, y - 8, 43, 15, 22, "#374f5a");
  oval(pt(x + 54, y + 7, 44), 5, 3, "#a39584");
  front(x + 49, y + 7, 44, 10, 10, "#e1dfd5");
  oval(pt(x + 54, y + 7, 54), 5, 3, "#fafafa");
  oval(pt(x + 54, y + 7, 54), 4, 2, "#765645");
  const v = y + 48;
  shadow(x, v, 35, 18);
  box(x - 3, v - 3, 1, 6, 6, 21, "#adb8b8", "#899ba1");
  box(x - 16, v - 13, 20, 32, 27, 5, "#374a5a", "#1b2c3b");
  if (!away) person(c, pt(x, v), index, false, phase);
  box(x - 16, v + 9, 20, 32, 5, 26, "#52616e", "#1a2a36");
  for (let i = 0; i < 7; i++) front(x - 13, v + 14, 24 + i * 3, 26, 1, "#344450");
  box(x - 2, v + 15, 16, 4, 3, 18, "#b9c3c6", "#77838b");
}

export function transfer(c: Ctx, from: Point, to: Point, t: number) {
  c.save();
  c.strokeStyle = "#b3f3ec";
  c.lineWidth = 2;
  c.setLineDash([5, 5]);
  c.beginPath();
  c.moveTo(from.x, from.y);
  const mid = { x: (from.x + to.x) / 2 + 64, y: Math.min(from.y, to.y) - 76 };
  c.quadraticCurveTo(mid.x, mid.y, to.x, to.y);
  c.stroke();
  const along = (a: number, b: number, d: number) => a * (1 - t) ** 2 + 2 * t * (1 - t) * b + d * t * t;
  c.beginPath();
  c.arc(along(from.x, mid.x, to.x), along(from.y, mid.y, to.y), 6, 0, Math.PI * 2);
  c.shadowColor = "#59fdeb";
  c.shadowBlur = 15;
  c.fillStyle = "#d5fffa";
  c.fill();
  c.restore();
}
