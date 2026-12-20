/** Architectural illustration of the office. No activity or usage data is shown before sign-in. */
export function OfficeSkyline() {
  return (
    <svg viewBox="0 -28 640 528" aria-hidden className="mx-auto mb-6 max-h-[57vh] w-full max-w-2xl">
      <defs>
        <pattern id="grid" width="80" height="40" patternUnits="userSpaceOnUse">
          <path d="M0 20 40 0 80 20 40 40Z" fill="none" stroke="#68bacd" strokeOpacity=".24" />
        </pattern>
        <radialGradient id="fade">
          <stop offset=".5" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="floor"><ellipse cx="320" cy="340" rx="338" ry="160" fill="url(#fade)" /></mask>
        <linearGradient id="glass" x2=".8" y2="1">
          <stop stopColor="#2c6d89" />
          <stop offset="1" stopColor="#0c223b" />
        </linearGradient>
        <linearGradient id="roof" x2="1" y2=".4">
          <stop stopColor="#63d4d7" />
          <stop offset="1" stopColor="#28749a" />
        </linearGradient>
        <pattern id="windows" width="50" height="60" patternUnits="userSpaceOnUse">
          <path d="M0 0H50M0 12H50M0 24H50M0 36H50M0 48H50" stroke="#84e1e7" strokeOpacity=".4" />
          <path d="M0 0V60M10 0V60M20 0V60M30 0V60M40 0V60" stroke="#081e32" />
          <path d="M2 3h6v6H2zM22 27h16v6H22zM12 51h6v6h-6z" fill="#96fdf0" opacity=".78" />
        </pattern>
      </defs>
      <rect width="640" height="500" fill="url(#grid)" mask="url(#floor)" />
      <g fill="none" stroke="#5fdadd" strokeWidth="1.5">
        <path d="M40 300 320 440 600 300M80 320 320 200 560 320M120 380 200 340 320 400 440 340 520 380" />
        {[80, 560, 320].map((x) => (
          <circle key={x} cx={x} cy={x === 320 ? 440 : 320} r="5" fill="#92fdf0" />
        ))}
      </g>
      <Tower x={320} y={270} width={100} height={228} />
      <Tower x={160} y={320} width={60} height={120} />
      <Tower x={480} y={320} width={60} height={156} />
      <Tower x={320} y={384} width={60} height={84} />
    </svg>
  );
}

function Tower({ x, y, width: w, height: h }: { x: number; y: number; width: number; height: number }) {
  return (
    <g transform={`translate(${x} ${y - h})`}>
      {[-1, 1].map((side) => (
        <g key={side} transform={`matrix(${side} -.5 0 1 0 ${w / 2})`}>
          <rect width={w} height={h} fill={side === -1 ? "url(#glass)" : "#0d2d43"} />
          <rect width={w} height={h} fill="url(#windows)" stroke="#5da8be" opacity={side === -1 ? 1 : .65} />
          <rect width={w} height="5" fill="#67ede0" />
        </g>
      ))}
      <path d={`M${-w} 0 0 ${-w / 2} ${w} 0 0 ${w / 2}Z`} fill="url(#roof)" stroke="#a0fff2" />
      <path d="M-24 0 0 -12 24 0 0 12Z" fill="#103850" stroke="#94f7f2" />
      <path d="M0 0V-36" stroke="#9af6ff" />
      <circle cy="-36" r="11" fill="#64f5e2" opacity=".22" />
      <circle cy="-36" r="4" fill="#b9fff7" />
    </g>
  );
}
