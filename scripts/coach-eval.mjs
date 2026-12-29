import { readFile, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { evaluate } from "../src/lib/coach/model.mjs";

// This explicit CLI invocation is for synthetic, opted-in evaluation only.
// It intentionally has no local/rule-based fallback.
const h = JSON.parse(await readFile(process.argv[2], "utf8"));
const usage = { prompt_tokens: 0, completion_tokens: 0 };
const started = performance.now();
const analysis = await evaluate(h, {
  uid: process.env.COACH_SCORING_UID || "",
  optIn: process.env.COACH_OPT_IN === "1",
  env: process.env,
  onUsage: (u) => {
    usage.prompt_tokens += Number(u.prompt_tokens) || 0;
    usage.completion_tokens += Number(u.completion_tokens) || 0;
  },
});
const output = {
  ...analysis,
  usage,
  seconds: (performance.now() - started) / 1000,
};
const serialized = JSON.stringify(output);
if (process.argv[3]) await writeFile(process.argv[3], serialized);
else console.log(serialized);
