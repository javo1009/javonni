import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep the dev badge away from the sidebar's sign-out control.
  devIndicators: { position: "bottom-right" },
  poweredByHeader: false,
  // Parallel dev servers / builds can each use their own output folder (NEXT_DIST_DIR=.next-a next dev -p 3101).
  distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
