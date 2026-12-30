export type CoachReservation = {
  id: string;
  month: string;
  inputTokens: number;
  maxCompletionTokens: number;
  reservedMicros: number;
  resetAt: string;
};

export type CoachUsage = {
  input_tokens?: number | string;
  output_tokens?: number | string;
  prompt_tokens?: number | string;
  completion_tokens?: number | string;
};

export class CoachLimitError extends Error {
  resetAt: string;
  code: "COACH_LIMIT";
}
export class CoachAccessError extends Error {
  code: "COACH_ACCESS";
}

export function reserve(
  uid: string,
  bodyString: string,
  env?: NodeJS.ProcessEnv,
): Promise<CoachReservation>;
export function settle(
  reservation: CoachReservation | string,
  usage?: CoachUsage | null,
): Promise<{ id: string; chargedMicros: number; idempotent: boolean }>;
export function releaseUnbilled(reservation: CoachReservation): ReturnType<typeof settle>;
export function budgetStatus(uid: string): Promise<{
  spentMicros: number;
  reservedMicros: number;
  capMicros: number;
  resetAt: string;
} | null>;
