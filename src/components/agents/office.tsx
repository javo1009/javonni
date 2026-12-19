"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { WorldAgent, WorldEvent } from "@/domain/agents/world";
import { desk, envelope, person, room, type Point } from "./office-art";

type Props = {
  agents: WorldAgent[];
  events: WorldEvent[];
  selectedId: string;
  onSelect: (id: string) => void;
};

const lights = {
  idle: "#acbbd5", working: "#76ffd0", reading: "#a3caff",
  studying: "#ffcf7a", delegating: "#d9b3ff",
};

// Keep a clear lane to the library and academy, with more rows on narrow screens.
function seating(width: number, count: number) {
  const first = Math.min(count, width >= 390 ? 3 : 1);
  const columns = Math.max(2, Math.floor((width - 58) / 76));
  const height = 187 + Math.ceil((count - first) / columns) * 74;
  const seats = Array.from({ length: count }, (_, i) => {
    if (i < first) {
      const offset = first === 3 ? [0, -1, 1][i] * 84 : (i - (first - 1) / 2) * 84;
      return { x: Math.round(width / 2 + offset), y: 145 };
    }
    const row = Math.floor((i - first) / columns);
    const n = Math.min(count - first - row * columns, columns);
    const col = (i - first) % columns;
    return { x: Math.round(width / 2 + (col - (n - 1) / 2) * 76), y: 219 + row * 74 };
  });
  return { height, seats };
}

const pct = (n: number, total: number) => (n / total) * 100 + "%";
type Trip = { start: number; study: boolean };

/** Short trips play once even if the corresponding database operation finished between polls. */
function position(home: Point, trip: Trip, width: number, now: number, visitor: number) {
  const aisle = 18 + (visitor % 3) * 23;
  const arrival = { x: trip.study ? width - aisle : aisle, y: 105 };
  const t = (now - trip.start - Math.floor(visitor / 3) * 450) / 1550;
  if (t <= 0 || t >= 1) return null;
  const u = Math.min(t * 2.5, 1, (1 - t) * 2.5);
  return { x: home.x + (arrival.x - home.x) * u, y: home.y + (arrival.y - home.y) * u };
}

export function Office({ agents, events, selectedId, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(360);
  const { height, seats } = useMemo(() => seating(width, agents.length), [width, agents.length]);
  const backdrop = useRef<HTMLCanvasElement | null>(null);
  const visitors = useRef(new Map<string, Point>());
  const trips = useRef(new Map<string, Trip>());
  const letters = useRef(new Map<number, { start: number; from: string; to: string }>());
  const lastEvent = useRef(events[0]?.id ?? 0);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.min(540, Math.max(240, Math.round(entry.contentRect.width / 1.8))));
    });
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current!.getContext("2d")!;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const bg = backdrop.current ??= document.createElement("canvas");
    if (bg.width !== width || bg.height !== height) {
      bg.width = width;
      bg.height = height;
      room(bg.getContext("2d")!, width, height);
    }
    const now = performance.now();
    for (const e of [...events].reverse()) {
      if (e.id <= lastEvent.current) continue;
      if (e.kind === "reading" || e.kind === "studying") {
        trips.current.set(e.agentId, { start: now, study: e.kind === "studying" });
      }
      if (e.kind === "delegating" && e.targetId) {
        letters.current.set(e.id, { start: now, from: e.agentId, to: e.targetId });
      }
    }
    lastEvent.current = Math.max(lastEvent.current, events[0]?.id ?? 0);
    const homes = new Map(agents.map((a, i) => [a.id, seats[i]]));
    function paint() {
      const frame = performance.now();
      const tick = motion.matches ? 0 : Math.floor(frame / 100);
      c.drawImage(bg, 0, 0);
      visitors.current.clear();
      let students = 0, readers = 0;
      agents.forEach((agent, i) => {
        const trip = trips.current.get(agent.id);
        if (trip && !motion.matches) {
          const dest = position(seats[i], trip, width, frame, trip.study ? students++ : readers++);
          if (dest) visitors.current.set(agent.id, dest);
        }
        desk(c, seats[i], selectedId === agent.id, agent.state !== "idle", tick, visitors.current.has(agent.id), i);
      });
      // Retain the aisle assignments until the last group finishes its round trip.
      const duration = 1550 + Math.floor((Math.max(students, readers) - 1) / 3) * 450;
      for (const [id, trip] of trips.current) {
        if (frame - trip.start >= duration || motion.matches) trips.current.delete(id);
      }
      agents.forEach((a, i) => {
        const p = visitors.current.get(a.id);
        if (p) person(c, p, i, tick, true);
      });
      for (const [id, letter] of letters.current) {
        const from = homes.get(letter.from), to = homes.get(letter.to);
        const t = (frame - letter.start) / 1500;
        if (from && to && t < 1) envelope(c, from, to, motion.matches ? 0.5 : t);
        else letters.current.delete(id);
      }
    }
    paint();
    // Throttle to a sprite cadence and avoid redrawing outside the viewport.
    let visible = true;
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; });
    observer.observe(c.canvas);
    const interval = window.setInterval(() => {
      if (visible && !document.hidden && (!motion.matches || letters.current.size)) paint();
    }, 80);
    motion.addEventListener("change", paint);
    return () => {
      window.clearInterval(interval);
      observer.disconnect();
      motion.removeEventListener("change", paint);
    };
  }, [agents, events, height, seats, selectedId, width]);

  useEffect(() => {
    const view = container.current!;
    const button = view.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (button && (button.offsetTop < view.scrollTop ||
      button.offsetTop + button.offsetHeight > view.scrollTop + view.clientHeight)) {
      view.scrollTop = Math.max(0, button.offsetTop - view.clientHeight / 2);
    }
  }, [selectedId, width]);

  return (
    <div ref={container} className="max-h-[480px] overflow-y-auto bg-[#191931]" role="group" aria-label="Office desks">
      <div
        className="relative" style={{ aspectRatio: width + "/" + height }}
        onClickCapture={(event) => {
          // A walking sprite can pass in front of another agent's desk.
          // Keyboard clicks (detail 0) always target the named desk instead.
          if (!event.detail || !visitors.current.size) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const x = (event.clientX - rect.left) * width / rect.width;
          const y = (event.clientY - rect.top) * height / rect.height;
          for (const [id, p] of visitors.current) {
            if (Math.abs(x - p.x) <= 11 && y > p.y - 30 && y < p.y + 3) {
              event.stopPropagation();
              return onSelect(id);
            }
          }
        }}
      >
        <canvas ref={canvas} width={width} height={height} aria-hidden="true"
          className="block size-full [image-rendering:pixelated]" />
        {(["Library", "Academy", "Archive"] as const).map((label, i) => (
          <span key={label} aria-hidden="true"
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 border border-[#ac755f] bg-[#3e2e48] px-1 font-mono text-[9px] leading-[1.35] font-bold tracking-wider text-[#ffda98] uppercase"
            style={{ left: pct(i ? width - 34 : 34, width), top: pct(i === 2 ? 151 : 14, height) }}>
            {label}
          </span>
        ))}
        {agents.map((agent, index) => {
          const { x, y } = seats[index];
          const selected = selectedId === agent.id;
          return (
            <button type="button" key={agent.id} title={agent.name + " · " + agent.state}
              aria-label={agent.name + ", " + agent.state}
              aria-pressed={selected} onClick={() => onSelect(agent.id)}
              className="group absolute flex -translate-x-1/2 cursor-pointer items-start justify-center rounded-md focus-visible:outline-2 focus-visible:outline-white"
              style={{ left: pct(x, width), top: pct(y - 60, height), width: pct(74, width), height: pct(69, height) }}>
              <span className={"flex max-w-full items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[11px] leading-tight font-semibold shadow-md group-hover:border-white " +
                (selected ? "border-[#82f8d6] bg-[#122d37] text-[#a7ffe4]" : "border-[#5a6585] bg-[#1a1b36] text-white")}>
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ background: lights[agent.state] }} />
                <span className="truncate">{agent.name}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
