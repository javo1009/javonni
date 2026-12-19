"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import type { WorldAgent, WorldEvent } from "@/domain/agents/world";
import { floorPlan, person, room, transfer, workstation, type Point } from "./office-art";

type Props = {
  agents: WorldAgent[];
  events: WorldEvent[];
  selectedId: string;
  onSelect: (id: string) => void;
};

type Visit = { start: number; academy: boolean };
const pct = (x: number, size: number) => (x / size) * 100 + "%";
const labels = [
  { name: "Library", x: 114, y: 225 },
  { name: "Boardroom", x: 882, y: 225 },
  { name: "Academy", x: 880, y: 332 },
  { name: "Archive", x: 108, y: 338 },
];

export function Office({ agents, events, selectedId, onSelect }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const background = useRef<HTMLCanvasElement | null>(null);
  const visits = useRef(new Map<string, Visit>());
  const transfers = useRef(new Map<number, { start: number; from: string; to: string }>());
  const last = useRef(events[0]?.id ?? 0);
  const visitors = useRef(new Map<string, Point>());
  const [zoom, setZoom] = useState(1);
  const plan = useMemo(() => floorPlan(agents.length), [agents.length]);
  const { width, height, seats, project } = plan;

  useEffect(() => {
    const c = canvas.current!.getContext("2d")!;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const bg = (background.current ??= document.createElement("canvas"));
    if (bg.width !== width * 2 || bg.height !== height * 2) {
      bg.width = width * 2;
      bg.height = height * 2;
      const ink = bg.getContext("2d")!;
      ink.scale(2, 2);
      room(ink, plan);
    }
    c.setTransform(2, 0, 0, 2, 0, 0);
    const now = performance.now();
    if (!still.matches)
      for (const event of [...events].reverse()) {
        if (event.id <= last.current) continue;
        if (event.kind === "reading" || event.kind === "studying") {
          visits.current.set(event.agentId, {
            start: now,
            academy: event.kind === "studying",
          });
        }
        if (event.kind === "delegating" && event.targetId) {
          transfers.current.set(event.id, {
            start: now,
            from: event.agentId,
            to: event.targetId,
          });
        }
      }
    last.current = Math.max(last.current, events[0]?.id ?? 0);
    const stations = new Map(agents.map((a, i) => [a.id, project(seats[i], 60)]));
    function paint() {
      const now = performance.now();
      const phase = still.matches ? 0 : now / 80;
      c.drawImage(bg, 0, 0, width, height);
      visitors.current.clear();
      agents.forEach((agent, i) => {
        const seat = seats[i];
        const trip = visits.current.get(agent.id);
        if (trip) {
          const t = (now - trip.start) / 2300;
          if (t >= 1 || still.matches) visits.current.delete(agent.id);
          else {
            const u = Math.min(t * 2.4, 1, (1 - t) * 2.4);
            const dest = {
              x: trip.academy ? 839 + (i % 3) * 36 : 126 + (i % 3) * 32,
              y: trip.academy ? 355 : 219,
            };
            const x = seat.x + (dest.x - seat.x) * Math.min(1, u * 1.4);
            const y = seat.y + 48 + (dest.y - seat.y - 48) * Math.max(0, (u - 0.5) * 2);
            visitors.current.set(agent.id, project({ x, y }));
          }
        }
        workstation(
          c,
          plan,
          seat,
          i,
          agent.state !== "idle",
          selectedId === agent.id,
          visitors.current.has(agent.id),
          phase,
        );
      });
      for (let i = agents.length; i < seats.length; i++) {
        workstation(c, plan, seats[i], i, false, false, true, -1);
      }
      for (const [id, p] of visitors.current)
        person(
          c,
          p,
          agents.findIndex((a) => a.id === id),
          true,
          phase,
        );
      for (const [id, path] of transfers.current) {
        const a = stations.get(path.from),
          b = stations.get(path.to);
        const t = (now - path.start) / 1800;
        if (a && b && !still.matches && t < 1) transfer(c, a, b, t);
        else transfers.current.delete(id);
      }
    }
    let visible = true;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
    });
    observer.observe(c.canvas);
    const busy = agents.some((a) => a.state !== "idle");
    const timer = setInterval(() => {
      if (!document.hidden && visible && !still.matches && (busy || transfers.current.size || visits.current.size))
        paint();
    }, 50);
    paint();
    still.addEventListener("change", paint);
    return () => {
      clearInterval(timer);
      observer.disconnect();
      still.removeEventListener("change", paint);
    };
  }, [agents, events, height, plan, project, seats, selectedId, width]);

  useEffect(() => {
    const view = viewport.current!;
    const button = view.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!button) return;
    view.scrollLeft = button.offsetLeft - view.clientWidth / 2;
    const top = button.offsetTop;
    if (top < view.scrollTop || top + button.offsetHeight > view.scrollTop + view.clientHeight)
      view.scrollTop = top - view.clientHeight / 2;
  }, [selectedId, zoom]);

  return (
    <div className="relative border-y border-border bg-[#162432]" role="group" aria-label="Office desks">
      <div ref={viewport} className="max-h-[580px] overflow-auto">
        <div
          className="relative"
          style={{
            aspectRatio: width + "/" + height,
            minWidth: 760 * zoom,
            width: 100 * zoom + "%",
          }}
          onClickCapture={(event) => {
            if (!event.detail) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const x = ((event.clientX - rect.left) * width) / rect.width;
            const y = ((event.clientY - rect.top) * height) / rect.height;
            for (const [id, p] of visitors.current) {
              if (Math.abs(x - p.x) < 20 && y > p.y - 78 && y < p.y) {
                event.stopPropagation();
                return onSelect(id);
              }
            }
          }}
        >
          <canvas
            ref={canvas}
            width={width * 2}
            height={height * 2}
            aria-hidden="true"
            className="block size-full"
          />
          {labels.map((label) => {
            const p = project(label);
            return (
              <span
                key={label.name}
                aria-hidden="true"
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded bg-[#10202ed9] px-2 py-1 text-[9px] font-semibold tracking-[.12em] text-white uppercase"
                style={{ left: pct(p.x, width), top: pct(p.y, height) }}
              >
                {label.name}
              </span>
            );
          })}
          {agents.map((a, i) => {
            const p = project(seats[i], 126);
            const selected = a.id === selectedId;
            return (
              <button
                key={a.id}
                type="button"
                aria-pressed={selected}
                title={a.name + " · " + a.state}
                aria-label={a.name + ", " + a.state}
                onClick={() => onSelect(a.id)}
                className="absolute flex -translate-x-1/2 cursor-pointer items-start justify-center rounded focus-visible:outline-2 focus-visible:outline-white"
                style={{
                  left: pct(p.x, width),
                  top: pct(p.y, height),
                  height: pct(140, height),
                  width: pct(166, width),
                }}
              >
                <span
                  className={
                    "flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-semibold shadow-md " +
                    (selected
                      ? "border-[#90f2db] bg-[#123938] text-[#b6fced]"
                      : "border-[#ffffff44] bg-[#142638] text-white")
                  }
                >
                  <span
                    className={
                      "size-1.5 shrink-0 rounded-full " + (a.state === "idle" ? "bg-slate-400" : "bg-emerald-300")
                    }
                  />
                  <span className="truncate">{a.name}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="absolute top-3 left-3 flex divide-x divide-white/15 overflow-hidden rounded-md border border-white/20 bg-[#142333e6] text-white shadow-md">
        {[-1, 1].map((direction) => (
          <button
            type="button"
            key={direction}
            aria-label={direction > 0 ? "Zoom in" : "Zoom out"}
            className="p-2 hover:bg-white/10 disabled:opacity-40"
            disabled={direction < 0 ? zoom <= 1 : zoom >= 2}
            onClick={() => setZoom((z) => z + direction * 0.25)}
          >
            {direction > 0 ? <Plus size={16} /> : <Minus size={16} />}
          </button>
        ))}
      </div>
    </div>
  );
}
