import type { Analysis } from "../plan";
export type CoachAnalysis = Omit<Analysis, "mode"> & {
  mode: Analysis["mode"] | "limit";
  resetAt?: string;
};
export type CoachUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  [key: string]: unknown;
};
export function evaluate(
  input: object,
  options?: {
    uid?: string;
    optIn?: boolean;
    env?: NodeJS.ProcessEnv;
    onUsage?: (usage: CoachUsage) => void;
  },
): Promise<CoachAnalysis>;
export function configuredFor(uid: string, env?: NodeJS.ProcessEnv): boolean;
export function endpoint(
  env?: NodeJS.ProcessEnv,
): { url: string; key: string; model: string; timeout: number } | null;

export function assessEvidence(
  data: object,
  uid: string,
  options?: {
    env?: NodeJS.ProcessEnv;
    onUsage?: (usage: CoachUsage) => void;
  },
): Promise<unknown>;
