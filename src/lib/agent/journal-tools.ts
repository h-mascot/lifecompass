import { z } from "zod";
import { tool } from "./tool";
import { journal, Failure } from "../database";
import { normalize } from "../import";
import { analyze, ratings } from "../insights";
import { entries, type Journal } from "../journal";
import { reviewId, reviewFields } from "./reviews";
import { restorePlan } from "../planning";
export const journalTools = [
  tool(
    "get_insights",
    "reviews:read",
    "Annual ratings, recurring themes and outcomes against earlier intentions.",
    z.strictObject({ year: reviewFields.year }),
    async ({ db, user_id }, { year }) => {
      const all = entries(
        (await journal(db, user_id).read()) as unknown as Journal,
      );
      const earlier = new Set(all.map((r) => r.upgraded_from));
      const rows = all.filter((r) => !earlier.has(r.id));
      return { ratings: ratings(rows, year), ...analyze(rows, year) };
    },
  ),
  tool(
    "finish_review",
    "reviews:write",
    "Complete a review.",
    z.strictObject({ review_id: reviewId }),
    async ({ db, user_id, targets }, { review_id }) => {
      targets.push(review_id);
      return journal(db, user_id).write("save", {
        id: review_id,
        completed: true,
      });
    },
  ),
  tool(
    "upgrade_review",
    "reviews:write",
    "Copy a quick or standard review to the next mode.",
    z.strictObject({ review_id: reviewId, mode: z.enum(["ok", "deep"]) }),
    async ({ db, user_id, targets }, { review_id, mode }) => {
      const result = await journal(db, user_id).write("upgrade", {
        id: review_id,
        mode,
      });
      targets.push(review_id, result.id);
      return result;
    },
  ),
  tool(
    "import_journal",
    ["journal:import", "reviews:write"],
    "Merge a single-owner archive. Plan imports also require all planning writes. Never imports credentials, source grants or consent.",
    z.strictObject({ archive: z.string().min(1) }),
    async ({ db, user_id, scopes }, { archive }) => {
      let dump;
      try {
        dump = normalize(archive);
      } catch {
        throw new Failure(400, "Invalid archive");
      }
      const compass = archive.trim().startsWith("{")
        ? JSON.parse(archive).compass
        : undefined;
      if (compass !== undefined) {
        if (
          ![
            "plan:write",
            "daily:write",
            "periods:write",
            "recommendations:write",
            "alignment:check",
          ].every((s) => scopes.includes(s))
        )
          throw new Failure(403, "Requires planning writes");
        if (compass?.version !== 2)
          throw new Failure(400, "Unsupported plan version");
        await restorePlan(db, user_id, compass.plan);
      }
      return journal(db, user_id).restore(dump);
    },
  ),
];
