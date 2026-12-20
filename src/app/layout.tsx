import type { Metadata, Viewport } from "next";
import { themeInitScript } from "@/components/shell/theme-toggle";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Agent World",
    template: "%s · Agent World",
  },
  description:
    "Manage your Agent World team, assign research and review reports.",
};

export const viewport: Viewport = {
  themeColor: "#08111d",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
