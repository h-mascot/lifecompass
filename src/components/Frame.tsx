"use client";
import { useEffect, useState, type ReactNode } from "react";
const paths: Record<string, string> = {
  Today: "M3 16h18M2 20h20M7 16a5 5 0 0110 0M12 3v3M3.6 7.6l2 2M20.4 7.6l-2 2",
  Plan: "M4 6l5-3 6 3 5-3v15l-5 3-6-3-5 3zM9 3v15M15 6v15",
  Reviews:
    "M8 3v4m8-4v4M4 10h16M6 5h12a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2M9 15l2 2 4-4",
  Coach: "M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z",
  History: "M3 6v5h5M4 10a8.5 8.5 0 118.5 10.5A8.5 8.5 0 015 17M12 7v5l3 2",
  Timeline: "M5 3v18M9 5h11M9 12h8M9 19h10",
  Insights: "M5 19v-6M12 19V4m7 15V9",
  Search: "M18 10.5a7.5 7.5 0 11-15 0 7.5 7.5 0 0115 0ZM16 16l5 5",
  Import: "M12 15V3M7 10l5 5 5-5M4 15v5h16v-5",
  Print: "M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6z",
  Settings: "M2 6h4m4 0h12M2 18h12m4 0h4M8 4a2 2 0 1 0 0 4 2 2 0 1 0 0-4M16 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4",
  "Sign out": "M10 4H4v16h6M9 12h12m-5-5 5 5-5 5",
  Moon: "M20.5 14A8.8 8.8 0 0110 3.5 8.8 8.8 0 1020.5 14z",
  Sun: "M17 12a5 5 0 11-10 0 5 5 0 1110 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5M18.5 18.5L20 20M20 4l-1.5 1.5M5.5 18.5L4 20",
  Arrow: "M4 12h15m-6-6 6 6-6 6",
  Plus: "M12 5v14M5 12h14",
  Check: "M4 12l5 5 11-11",
  Pen: "M4 16l12-12a2.8 2.8 0 014 4L8 20l-5 1zM14 6l4 4",
  Lock: "M5 10h14v11H5zM8 10V7a4 4 0 018 0v3M12 14v3",
};
export function Icon({ name }: { name: string }) {
  return (
    <svg
      aria-hidden="true"
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function Brand() {
  return (
    <div className="brand">
      <svg viewBox="0 0 44 44" aria-hidden="true" width="37" height="37">
        <circle
          cx="22"
          cy="22"
          r="19"
          stroke="currentColor"
          strokeWidth="1.7"
          fill="none"
        />
        <path
          d="M22 1v6m21 15h-6M22 43v-6M1 22h6"
          stroke="currentColor"
          strokeWidth="1.6"
        />
        <path d="M11 33l6-16 10 10z" fill="currentColor" />
        <path d="M33 11L17 17l10 10z" fill="#cf7548" />
        <circle cx="22" cy="22" r="2.5" fill="var(--paper)" />
      </svg>
      Life Compass
    </div>
  );
}
export function Theme() {
  const [dark, set] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem("lc-appearance");
    if (saved) document.documentElement.dataset.theme = saved;
    set(
      saved
        ? saved === "dark"
        : matchMedia("(prefers-color-scheme:dark)").matches,
    );
  }, []);
  return (
    <button
      className="quiet appearance"
      aria-label={dark ? "Use light mode" : "Use dark mode"}
      onClick={() => {
        const theme = dark ? "light" : "dark";
        document.documentElement.dataset.theme = theme;
        localStorage.setItem("lc-appearance", theme);
        set(!dark);
      }}
    >
      <Icon name={dark ? "Sun" : "Moon"} />
    </button>
  );
}
export const mainTabs = ["Today", "Plan", "Reviews", "Coach", "History"];
export function Frame({
  tab,
  busy,
  leave,
  children,
}: {
  tab: string;
  busy: boolean;
  leave: (t: string) => void;
  children: ReactNode;
}) {
  const link = (t: string) => (
    <button
      key={t}
      type="button"
      onClick={() => leave(t)}
      disabled={busy}
      aria-pressed={tab === t || (t === "Timeline" && tab === "Write")}
    >
      <Icon name={t} />
      {t}
    </button>
  );
  return (
    <div className="shell">
      <aside className="rail no-print">
        <header>
          <Brand />
          <Theme />
        </header>
        <nav aria-label="Workspace" className="mainTabs">
          {mainTabs.map(link)}
        </nav>
        <nav aria-label="Yearly journal" className="journalTabs">
          <small>Yearly journal</small>
          {["Timeline", "Insights", "Search", "Import", "Print", "Settings"].map(link)}
        </nav>
        <div className="signout">{link("Sign out")}</div>
      </aside>
      <div className="workspace">{children}</div>
    </div>
  );
}
