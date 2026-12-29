import { readFile } from "node:fs/promises";
import { evaluate } from "../src/lib/coach/model.mjs";

// This explicit CLI invocation is for synthetic, opted-in evaluation only.
const h = JSON.parse(await readFile(process.argv[2], "utf8"));
const { result } = await evaluate(h, { optIn: true });
console.log(JSON.stringify(result));
