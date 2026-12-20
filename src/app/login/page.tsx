import { redirect } from "next/navigation";
import { getCurrentUser } from "@/server/dal";
import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/auth-forms";
import { OfficeSkyline } from "@/components/auth/office-skyline";
import { Logo } from "@/components/shell/app-shell";
import { ThemeToggle } from "@/components/shell/theme-toggle";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage() {
  if ((await getCurrentUser())?.role === "admin") redirect("/admin");
  return (
    <main className="grid min-h-dvh lg:grid-cols-[46%_54%]">
      <section className="flex flex-col px-6 py-7 sm:px-12 sm:py-10">
        <header className="flex items-center justify-between">
          <Logo />
          <ThemeToggle />
        </header>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-12">
          <h1 className="text-3xl font-semibold tracking-tight text-ink">Welcome back</h1>
          <p className="mb-8 mt-2 text-ink-2">Sign in to your Agent World workspace.</p>
          <LoginForm />
          {process.env.NEXT_PUBLIC_DEMO_MODE === "1" && (
            <div className="mt-6 rounded-lg border border-border bg-surface p-4 text-sm text-ink-2">
              <p className="mb-1 font-semibold text-ink">Demo administrator</p>
              <code>admin@ascent.demo</code>
              <br />
              <code>ascent-demo-2027</code>
            </div>
          )}
        </div>
      </section>
      <aside className="hidden flex-col justify-center overflow-hidden border-l border-white/10 bg-[radial-gradient(ellipse_at_50%_36%,#1a435c,#0b1d31_65%,#081422)] px-[5vw] py-12 text-white lg:flex">
        <OfficeSkyline />
        <div className="mx-auto w-full max-w-xl">
          <h2 className="text-3xl font-semibold tracking-tight">Your agent operations center</h2>
          <p className="mt-3 max-w-md leading-relaxed text-slate-300">
            Assign research, follow your team in the live office and review the evidence behind each report.
          </p>
        </div>
      </aside>
    </main>
  );
}
