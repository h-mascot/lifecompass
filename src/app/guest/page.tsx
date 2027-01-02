import GuestFlow from "./GuestFlow";
import type { Mode } from "@/lib/types";

const MODES: Mode[] = ["quick", "ok", "deep"];

export default function GuestPage({
  searchParams,
}: {
  searchParams: { mode?: string | string[] };
}) {
  const requestedMode = searchParams.mode;
  const mode = Array.isArray(requestedMode) ? requestedMode[0] : requestedMode;
  const initialMode = MODES.includes(mode as Mode) ? (mode as Mode) : null;

  return <GuestFlow key={initialMode ?? "choose"} initialMode={initialMode} />;
}
