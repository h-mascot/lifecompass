import { createHash } from "node:crypto";
import { parseSql, tables, type Dump, type Row, type Table } from "./sql";

function row(value: unknown): Row {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected a record");
  return value as Row;
}
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(row) : [row(value)];
}
function canonical(value: unknown): Row {
  return Object.fromEntries(
    Object.entries(row(value)).map(([key, v]) => [
      key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()),
      v,
    ]),
  );
}
function stableId(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
function infer(r: Row): Table {
  if ("year" in r) return "reflections";
  if ("question_id" in r || "questionId" in r) return "responses";
  if ("type" in r) return "achievements";
  if ("email" in r || "theme" in r || "full_name" in r || "avatar_url" in r)
    return "profiles";
  throw Error("Unknown row format");
}

function collect(input: unknown): Dump {
  const out: Dump = {
    profiles: [],
    reflections: [],
    responses: [],
    achievements: [],
  };
  function append(source: unknown) {
    if (Array.isArray(source)) {
      source.forEach(append);
      return;
    }
    const obj = row(source);
    if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1)
      throw Error("Unsupported export version");
    if ("lifecompass-storage" in obj) {
      const value = obj["lifecompass-storage"];
      return append(typeof value === "string" ? JSON.parse(value) : value);
    }
    if ("state" in obj) return append(obj.state);
    if ("table" in obj) {
      const table = String(obj.table).replace(/^public\./, "") as Table;
      if (!tables.includes(table)) throw Error("Unknown table");
      for (const item of rows(obj.rows ?? obj.data)) out[table].push(item);
      return;
    }
    if ("year" in obj || "question_id" in obj) {
      out[infer(obj)].push(obj);
      return;
    }
    let recognized = false;
    for (const key of tables) {
      const data =
        obj[key] ??
        obj["public." + key] ??
        (key === "profiles" ? obj.profile : undefined);
      if (data === undefined || data === null) continue;
      if (
        key === "responses" &&
        !Array.isArray(data) &&
        ("currentReflection" in obj || "currentYear" in obj)
      )
        continue;
      recognized = true;
      for (const item of rows(data)) out[key].push(item);
    }
    if (obj.journeys) {
      recognized = true;
      for (const [year, item] of Object.entries(obj.journeys)) {
        out.reflections.unshift({ year: Number(year), ...row(item) });
      }
    }
    const active = obj.currentReflection;
    if (
      active ||
      (obj.currentYear &&
        obj.mode &&
        obj.responses &&
        Object.keys(obj.responses).length)
    ) {
      recognized = true;
      const draft = active
        ? row(active)
        : {
            year: obj.currentYear,
            mode: obj.mode,
            startedAt: obj.journeyStartedAt,
          };
      out.reflections.push({
        ...draft,
        responses: { ...(draft.responses as Row), ...(obj.responses as Row) },
      });
    }
    if (recognized && obj.theme && out.profiles.length === 0)
      out.profiles.push({ theme: obj.theme });
    if (!recognized) {
      if ("data" in obj) return append(obj.data);
      if ("public" in obj) return append(obj.public);
      out[infer(obj)].push(obj);
    }
  }
  append(input);
  return out;
}

export function normalize(input: string): Dump {
  const raw = input.trim();
  const data = /^[\[{]/.test(raw) ? collect(JSON.parse(raw)) : parseSql(raw);
  if (!tables.some((key) => data[key].length))
    throw Error("No journal data found");
  const owners = new Set<string>();
  function clean(value: unknown, profile = false) {
    const r = canonical(value);
    const owner = r.user_id ?? (profile ? r.id : undefined);
    if (owner != null) owners.add(String(owner));
    if (owners.size > 1) throw Error("Import only one account at a time");
    delete r.user_id;
    if (profile) delete r.id;
    return r;
  }
  if (data.profiles.length > 1) throw Error("Multiple profiles");
  const profiles = data.profiles.map((r) => clean(r, true));
  const entries = new Map<string, Row>();
  const answers = new Map<string, Row>();
  function answer(source: unknown) {
    const r = clean(source);
    if (!r.reflection_id || !r.question_id || !("value" in r))
      throw Error("Incomplete response");
    const key = stableId("answer", r.reflection_id, r.question_id);
    const previous = answers.get(key);
    answers.set(key, { ...previous, ...r, id: r.id ?? previous?.id ?? key });
  }
  for (const source of data.reflections) {
    const r = clean(source);
    if (
      !Number.isInteger(r.year) ||
      !["quick", "ok", "deep"].includes(String(r.mode))
    )
      throw Error("Invalid reflection");
    const id = String(
      r.id ??
        stableId("entry", r.year, r.period ?? "year_end", r.mode, r.started_at),
    );
    const nested = r.responses;
    delete r.responses;
    const previous = entries.get(id);
    entries.set(id, {
      ...previous,
      ...r,
      id,
      period: r.period ?? previous?.period ?? "year_end",
    });
    if (Array.isArray(nested)) {
      for (const a of nested) answer({ ...row(a), reflection_id: id });
    } else if (nested) {
      for (const [question, item] of Object.entries(row(nested))) {
        const a =
          item !== null && typeof item === "object" && "value" in item
            ? item
            : { value: item };
        answer({ question_id: question, ...canonical(a), reflection_id: id });
      }
    }
  }
  data.responses.forEach(answer);
  const achievements = data.achievements.map((source) => {
    const r = clean(source);
    if (!r.type) throw Error("Missing achievement type");
    return { ...r, id: r.id ?? stableId("achievement", r.type) };
  });
  return {
    profiles,
    reflections: Array.from(entries.values()),
    responses: Array.from(answers.values()),
    achievements,
  };
}
