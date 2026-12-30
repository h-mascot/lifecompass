import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { Failure, draftConflict } from "../database";
import { getQuestionsForMode } from "../questions";
import { LIFE_AREAS } from "../types";
import { performanceQuestions, sources } from "../review-options";
import { reviewFields, reviewId, answerType } from "./reviews";
import { ModelCall, tool } from "./tool";
import { readPlan, requireCoach } from "../planning";
import { assessEvidence } from "../coach/model.mjs";
import { limit } from "../auth";
import { contexts } from "./context";
import { CoachLimitError } from "../coach/budget.mjs";

const year = reviewFields.year;
const source = z.enum(Object.keys(sources));
const text = z.string().trim().min(1);
const agentName = text.max(80).regex(/^[^\p{Cc}]+$/u);
const rating = z.int().min(1).max(10);
const citation = z.strictObject({
  source,
  reference: text.max(250),
  excerpt: text.max(2000),
});
const target = {
  year,
  review_id: reviewId.optional(),
  agent_name: agentName.optional(),
};
const slot = {
  ...target,
  question_id: text.max(80),
  area_id: z.enum(LIFE_AREAS.map((a) => a.id)).optional(),
  revises: z.uuid().optional(),
};
const submission = z.strictObject({
  ...slot,
  answer: z
    .union([
      text,
      rating,
      z.array(text).min(1).max(50),
      z.record(z.string(), text),
    ])
    .nullable(),
  reasoning: text.max(2000),
  citations: z.array(citation).max(8),
});
type Submission = z.infer<typeof submission>;
const slotSchema = z.strictObject(slot);
type Slot = z.infer<typeof slotSchema>;
const ownerText = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => !value.includes("\0"));
const performanceInput = z.strictObject({
  expected: z.record(z.string(), z.union([z.string(), rating])).optional(),
  year,
  agent_name: agentName,
  answers: z
    .strictObject({
      delivery: ownerText.optional(),
      judgment: ownerText.optional(),
      reliability: rating.optional(),
      mandate: ownerText.optional(),
    })
    .refine((v) => Object.keys(v).length > 0),
});
const sourceInput = z.strictObject({ source, enabled: z.boolean() });
const evidenceInput = z.strictObject({
  year,
  source,
  excerpt: ownerText,
  expected: z.string().max(2000).optional(),
});

function parse<T extends z.ZodType>(schema: T, raw: unknown) {
  const r = schema.safeParse(raw);
  if (!r.success) {
    const key = String(r.error.issues[0].path.at(-1) ?? "");
    const names: Record<string, string> = {
      agent_name: "Agent to review",
      year: "Year",
      excerpt: "Evidence",
      source: "Evidence source",
      answers: "Agent performance answers",
      ...Object.fromEntries(performanceQuestions.map((q) => [q.id, q.title])),
    };
    throw new Failure(400, "Check " + (names[key] ?? "the review field") + ".");
  }
  return r.data;
}
export async function changeSource(db: PoolClient, uid: string, body: unknown) {
  const { source, enabled } = parse(sourceInput, body);
  await db.query(
    `insert into review_sources(user_id,source,enabled) values($1,$2,$3)
 on conflict(user_id,source) do update set enabled=excluded.enabled`,
    [uid, source, enabled],
  );
  return { enabled };
}
async function activeSources(
  db: PoolClient,
  uid: string,
  lock = false,
): Promise<string[]> {
  const records = await db.query(
    "select source from review_sources where user_id=$1 and enabled order by source" +
      (lock ? " for share" : ""),
    [uid],
  );
  return records.rows.map((r) => r.source);
}
export async function supplyEvidence(
  db: PoolClient,
  uid: string,
  body: unknown,
) {
  const b = parse(evidenceInput, body);
  // The source lock also serializes creation after an excerpt was cleared.
  // Empty evidence must never reach a new assessment as a citation.
  const enabled = await db.query(
    "select 1 from review_sources where user_id=$1 and source=$2 and enabled for update",
    [uid, b.source],
  );
  if (!enabled.rowCount) throw new Failure(403, "Source is disabled");
  const key = [uid, b.source, b.year];
  const saved = await db.query(
    "select excerpt from review_evidence where user_id=$1 and source=$2 and year=$3",
    key,
  );
  const original = saved.rows[0]?.excerpt ?? "";
  if (
    b.expected !== undefined &&
    original !== b.expected &&
    original !== b.excerpt
  )
    throw draftConflict();
  if (b.excerpt) {
    await db.query(
      `insert into review_evidence(user_id,source,year,excerpt) values($1,$2,$3,$4)
       on conflict(user_id,source,year) do update set excerpt=excluded.excerpt`,
      [...key, b.excerpt],
    );
  } else {
    await db.query(
      "delete from review_evidence where user_id=$1 and source=$2 and year=$3",
      key,
    );
  }
  return { saved: true };
}
export async function savePerformance(
  db: PoolClient,
  uid: string,
  body: unknown,
) {
  const b = parse(performanceInput, body);
  const result = await db.query(
    `insert into agent_reviews as r(user_id,year,agent_name,answers) values($1,$2,$3,$4)
 on conflict(user_id,year,agent_name) do update set answers=r.answers || excluded.answers
 where $5::jsonb is null or not exists (
   select from jsonb_each(excluded.answers) patch
   where r.answers->patch.key is distinct from $5::jsonb->patch.key
     and r.answers->patch.key is distinct from patch.value
 )`,
    [uid, b.year, b.agent_name, b.answers, b.expected],
  );
  if (!result.rowCount) throw draftConflict();
  return { saved: true };
}
async function questions(
  db: PoolClient,
  uid: string,
  b: Pick<Slot, "year" | "review_id" | "agent_name">,
) {
  if (!!b.review_id === !!b.agent_name)
    throw new Failure(400, "Specify a review or an agent");
  if (b.agent_name) return performanceQuestions;
  const { rows } = await db.query(
    "select mode from reflections where user_id=$1 and year=$2 and id=$3 for share",
    [uid, b.year, b.review_id],
  );
  if (!rows.length) throw new Failure(404, "Review unavailable");
  return getQuestionsForMode(rows[0].mode);
}
async function question(db: PoolClient, uid: string, b: Slot) {
  const q = (await questions(db, uid, b)).find((q) => q.id === b.question_id);
  if (!q || Boolean(b.area_id) !== (!b.agent_name && q.type === "rating"))
    throw new Failure(400, "Check question and area");
  return q;
}
const fields =
  "id,year,review_id,agent_name,question_id,area_id,author,token_id is null as built_in,independent,answer,reasoning,citations,revision,revises,committed_at";
export async function assessments(db: PoolClient, uid: string, y?: number) {
  return (
    await db.query(
      `select ${fields} from assessments where user_id=$1 and ($2::int is null or year=$2) order by committed_at desc,id`,
      [uid, y],
    )
  ).rows;
}
export async function performance(db: PoolClient, uid: string, y?: number) {
  return (
    await db.query(
      "select year,agent_name,answers from agent_reviews where user_id=$1 and ($2::int is null or year=$2) order by year desc,agent_name",
      [uid, y],
    )
  ).rows;
}
export async function reviewData(db: PoolClient, uid: string) {
  const enabled = await activeSources(db, uid);
  return {
    contexts: await contexts(db, uid),
    assessments: await assessments(db, uid),
    performance: await performance(db, uid),
    sources: Object.keys(sources).map((source) => ({
      source,
      enabled: enabled.includes(source),
    })),
    evidence: (
      await db.query(
        "select source,year,excerpt from review_evidence where user_id=$1 and source=any($2::text[]) order by year,source",
        [uid, enabled],
      )
    ).rows,
  };
}
// Use the stable agent identity as well as the credential. Rotating a token
// cannot erase an earlier read. A broad search/export taints all reviews.
export async function priorRead(
  db: PoolClient,
  uid: string,
  token: string,
  agent: string,
) {
  const r = await db.query(
    `select 1 from agent_activity where user_id=$1 and (token_id=$2 or agent=$3)
 and outcome='ok' and tool=any($4::text[]) limit 1`,
    [
      uid,
      token,
      agent,
      [
        "get_review",
        "search_answers",
        "export_journal",
        "get_rating_context",
        "get_insights",
        "get_plan",
        "get_period_review",
        "check_alignment",
        "check_drift",
        "get_recommendations",
        "list_agent_reviews",
        "get_assessments",
      ],
    ],
  );
  return !!r.rowCount;
}
async function checkRevision(
  db: PoolClient,
  uid: string,
  b: Slot,
  author: string,
  token: string | null,
) {
  const keys = [
    uid,
    b.year,
    b.review_id ?? null,
    b.agent_name ?? null,
    b.question_id,
    b.area_id ?? null,
    author,
    token,
  ];
  const previous = (
    await db.query(
      `select id,revision,independent from assessments where user_id=$1 and year=$2
 and review_id is not distinct from $3 and agent_name is not distinct from $4 and question_id=$5
 and area_id is not distinct from $6 and author=$7 and (token_id is null)=($8::uuid is null)
 order by revision desc limit 1`,
      keys,
    )
  ).rows[0];
  if (previous?.id !== b.revises)
    throw new Failure(
      409,
      "Commit already exists or revision is stale. Supply the latest ID as revises.",
    );
  return { keys, previous };
}

type Evidence = { source: string; excerpt: string };

async function commit(
  db: PoolClient,
  uid: string,
  b: Submission,
  author: string,
  token: string | null,
  independent: boolean,
  expectedEvidence?: Evidence[],
) {
  const q = await question(db, uid, b);
  if (expectedEvidence) {
    // Even uncited excerpts may have influenced the result.
    const current = await ownerEvidence(db, uid, b.year);
    if (!isDeepStrictEqual(expectedEvidence, current))
      throw new Failure(409, "Evidence changed. Try again.");
  } else {
    const enabled = await activeSources(db, uid, true);
    if (b.citations.some((c) => !enabled.includes(c.source)))
      throw new Failure(403, "Source is disabled");
  }
  const answer = b.citations.length ? b.answer : null;
  if (answer !== null) {
    const valid =
      q.type === "rating" ? rating : "modes" in q ? answerType(q) : text;
    parse(valid, answer);
  }
  const reasoning =
    answer === null ? "Missing evidence. No score." : b.reasoning;
  if (b.agent_name)
    await db.query(
      "insert into agent_reviews(user_id,year,agent_name) values($1,$2,$3) on conflict do nothing",
      [uid, b.year, b.agent_name],
    );
  const { keys, previous } = await checkRevision(db, uid, b, author, token);
  const row = await db.query(
    `insert into assessments(user_id,year,review_id,agent_name,question_id,area_id,author,token_id,
 independent,answer,reasoning,citations,revision,revises) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
 on conflict do nothing returning ${fields}`,
    [
      ...keys,
      independent && previous?.independent !== false,
      answer === null ? null : JSON.stringify(answer),
      reasoning,
      JSON.stringify(b.citations),
      (previous?.revision ?? 0) + 1,
      b.revises,
    ],
  );
  if (!row.rowCount)
    throw new Failure(409, "Another assessment committed first");
  return row.rows[0];
}
async function ownerEvidence(db: PoolClient, uid: string, year: number) {
  requireCoach(await readPlan(db, uid, true));
  const enabled = await activeSources(db, uid, true);
  return (
    await db.query<Evidence>(
      "select source,excerpt from review_evidence where user_id=$1 and year=$2 and source=any($3::text[]) order by source",
      [uid, year, enabled],
    )
  ).rows;
}

export async function prepareBuiltIn(
  db: PoolClient,
  uid: string,
  body: unknown,
) {
  const b = parse(slotSchema, body);
  const q = await question(db, uid, b);
  const evidence = await ownerEvidence(db, uid, b.year);
  const author = "Built-in coach";
  await checkRevision(db, uid, b, author, null);

  return async () => {
    let result: unknown = {
      answer: null,
      sources: [],
      reasoning: "No evidence",
    };
    if (evidence.length) {
      await limit("coach:" + uid, 40);
      try {
        result = await assessEvidence(
          {
            year: b.year,
            prompt: q.prompt,
            type: q.type,
            area: b.area_id,
            evidence,
          },
          uid,
        );
      } catch (error) {
        if (error instanceof CoachLimitError) {
          const reset = new Date(error.resetAt)
            .toISOString()
            .slice(0, 16)
            .replace("T", " ");
          throw new Failure(
            429,
            "Monthly coaching limit reached. Resets " + reset + " UTC.",
          );
        }
        throw new Failure(502, "Coach unavailable. Try again later.");
      }
    }
    const model = parse(
      z.strictObject({
        answer: submission.shape.answer,
        reasoning: text.max(2000),
        sources: z.array(source).max(8),
      }),
      result,
    );
    const citations = model.sources.map((s) => {
      const row = evidence.find((r) => r.source === s);
      if (!row) throw new Failure(400, "Unverified source");
      return {
        source: s,
        reference: "Owner evidence " + b.year,
        excerpt: row.excerpt,
      };
    });
    return (db: PoolClient, independent = true) =>
      commit(
        db,
        uid,
        { ...b, answer: model.answer, reasoning: model.reasoning, citations },
        author,
        null,
        independent,
        evidence,
      );
  };
}

export const assessmentTools = [
  tool(
    "assessment_brief",
    "assessment:submit",
    "Blind prompts and enabled source names. Specify review_id or agent_name.",
    z.strictObject(target),
    async ({ db, user_id }, b) => ({
      questions: await questions(db, user_id, b),
      areas: LIFE_AREAS,
      sources: await activeSources(db, user_id),
    }),
  ),
  tool(
    "submit_assessment",
    "assessment:submit",
    "Commit one blind answer or gap. For a life rating supply area_id. For performance use agent_name. Revisions require revises.",
    submission,
    async ({ db, user_id, id, agent, targets }, b) => {
      const assessment = await commit(
        db,
        user_id,
        b,
        agent,
        id,
        !(await priorRead(db, user_id, id, agent)),
      );
      targets.push(assessment.id);
      return { assessment };
    },
  ),
  tool(
    "run_assessment",
    ["assessment:run", "assessment:read"],
    "Ask the built-in coach using enabled owner evidence only.",
    slotSchema,
    async ({ db, user_id, agent, id, targets }, b) => {
      const infer = await prepareBuiltIn(db, user_id, b);
      return new ModelCall(async () => {
        const save = await infer();
        return async (db) => {
          const assessment = await save(
            db,
            !(await priorRead(db, user_id, id, agent)),
          );
          targets.push(assessment.id);
          return { assessment };
        };
      });
    },
  ),
  tool(
    "get_assessments",
    "assessment:read",
    "Read committed assessments with revision history.",
    z.strictObject({ year }),
    async ({ db, user_id }, b) => ({
      assessments: await assessments(db, user_id, b.year),
    }),
  ),
  tool(
    "list_agent_reviews",
    "assessment:read",
    "Year overview, human performance answers, assessor responses and performance prompts.",
    z.strictObject({ year }),
    async ({ db, user_id }, b) => ({
      questions: performanceQuestions,
      reviews: await performance(db, user_id, b.year),
      assessments: (await assessments(db, user_id, b.year)).filter(
        (a) => a.agent_name,
      ),
    }),
  ),
];
