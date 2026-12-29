import type { Analysis } from "../plan";
export function evaluate(
  input: object,
  options?: { optIn?: boolean; env?: NodeJS.ProcessEnv },
): Promise<Analysis>;
export function configuredFor(uid: string, env?: NodeJS.ProcessEnv): boolean;
export function endpoint(
  env?: NodeJS.ProcessEnv,
): { url: string; key: string; model: string; timeout: number } | null;

export function assessEvidence(data: object): Promise<unknown>;
