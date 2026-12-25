// Read data literals only. No part of the dump is ever evaluated by PostgreSQL.
const columns = {
  profiles: "id email full_name avatar_url theme created_at updated_at",
  reflections:
    "id user_id year period period_label mode progress completed started_at completed_at upgraded_from created_at updated_at",
  responses: "id reflection_id question_id value created_at updated_at",
  achievements: "id user_id type unlocked_at",
};
export type Table = keyof typeof columns;
export const tables = Object.keys(columns) as Table[];
export type Row = Record<string, unknown>;
export const maxRows = 25_000;
export type Dump = Record<Table, Row[]>;

function decode(s: string, unicode = false) {
  return s.replace(
    /\\(u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|x[\da-fA-F]{1,2}|.)/gs,
    (_, key: string) => {
      if (unicode && /^[uU]./.test(key))
        return String.fromCodePoint(parseInt(key.slice(1), 16));
      if (/^[0-7]/.test(key)) return String.fromCharCode(parseInt(key, 8));
      if (/^x./.test(key))
        return String.fromCharCode(parseInt(key.slice(1), 16));
      return (
        (
          { n: "\n", r: "\r", t: "\t", v: "\v", b: "\b", f: "\f" } as Record<
            string,
            string
          >
        )[key] ?? key
      );
    },
  );
}
function record(names: string[], values: (string | null)[]): Row {
  if (values.length !== names.length) throw Error("Wrong field count");
  return Object.fromEntries(
    names.map((name, i) => {
      const v = values[i];
      if (v === null) return [name, null];
      switch (name) {
        case "progress":
        case "year":
          return [name, Number(v)];
        case "completed":
          if (!/^(t|f|true|false|0|1)$/i.test(v))
            throw Error("Invalid boolean");
          return [name, /^(t|true|1)$/i.test(v)];
        case "value":
          return [name, JSON.parse(v)];
        default:
          return [name, v];
      }
    }),
  );
}

export function parseSql(input: string): Dump {
  const dump: Dump = {
    profiles: [],
    reflections: [],
    responses: [],
    achievements: [],
  };
  // Full pg_dump files include functions such as handle_new_user, whose
  // bodies also contain INSERT statements. Skip those bodies and comments.
  const header =
    /--[^\n]*|(\/\*)|"(?:""|[^"])*"|\bE'(?:''|\\[\s\S]|[^'\\])*'|'(?:''|[^'])*'|(?<![\w$\x80-\uFFFF])(\$(?:[A-Za-z_]\w*)?\$)|(?:(?:^|(?<=;))[ \t]*|\b)(INSERT\s+INTO|COPY)\s+(?:(?:"public"|public)\s*\.\s*)?"?(profiles|reflections|responses|achievements)\b"?\s*(?:\(([^)]*)\)\s*)?|(?:^|(?<=;))[ \t]*COPY[ \t][^;\n]*[ \t]FROM[ \t]+stdin[ \t]*;[^\n]*\n/gim;
  let pos = 0;
  function take(re: RegExp) {
    re.lastIndex = pos;
    const m = re.exec(input);
    if (m) pos = re.lastIndex;
    return m;
  }
  function requireToken(re: RegExp) {
    const m = take(re);
    if (!m) throw Error("Unsupported SQL data format");
    return m;
  }
  let rows = 0;
  function countRow() {
    if (++rows > maxRows) throw Error("Too many archive rows");
  }
  let match;
  while ((match = header.exec(input))) {
    if (match[1]) {
      const end = input.indexOf("*/", header.lastIndex);
      if (end < 0) throw Error("Unterminated block comment");
      header.lastIndex = end + 2;
      continue;
    }
    if (match[2]) {
      const end = input.indexOf(match[2], header.lastIndex);
      if (end < 0) throw Error("Unterminated dollar quote");
      header.lastIndex = end + match[2].length;
      continue;
    }
    if (!match[3]) {
      if (/^[ \t]*COPY/i.test(match[0])) {
        const terminator = /^\\\.\r?$/gm;
        terminator.lastIndex = header.lastIndex;
        if (!terminator.exec(input)) throw Error("Unterminated COPY block");
        header.lastIndex = terminator.lastIndex;
      }
      continue;
    }
    pos = header.lastIndex;
    const table = match[4].toLowerCase() as Table;
    const names = match[5]
      ? match[5].split(",").map((k) => k.trim().replace(/"/g, "").toLowerCase())
      : columns[table].split(" ");
    if (
      names.some((n) => !/^\w+$/.test(n)) ||
      new Set(names).size !== names.length
    )
      throw Error("Invalid column list");
    if (match[3].toLowerCase() === "copy") {
      requireToken(/from\s+stdin\s*;[^\n]*\n/iy);
      for (;;) {
        const line = requireToken(/([^\r\n]+)(?:\r?\n|$)/y)[1];
        if (line === "\\.") break;
        countRow();
        dump[table].push(
          record(
            names,
            line.split("\t").map((v) => (v === "\\N" ? null : decode(v))),
          ),
        );
      }
    } else {
      requireToken(/values\s*/iy);
      do {
        requireToken(/\(\s*/y);
        countRow();
        const values: (string | null)[] = [];
        do {
          const literal = requireToken(
            /(?:E'((?:''|\\[\s\S]|[^'\\])*)'|'((?:''|[^'])*)'|(null|true|false|[+-]?\d+))\s*(?:::\s*[\w."]+(?:\s+(?:(?:with|without)\s+time\s+zone|varying|precision))?\s*)?/iy,
          );
          values.push(
            literal[1] !== undefined
              ? decode(literal[1].replace(/''/g, "'"), true)
              : literal[2] !== undefined
                ? literal[2].replace(/''/g, "'")
                : /^null$/i.test(literal[3])
                  ? null
                  : literal[3],
          );
        } while (take(/,\s*/y));
        requireToken(/\)\s*/y);
        dump[table].push(record(names, values));
      } while (take(/,\s*/y));
      requireToken(/;|$/y);
    }
    header.lastIndex = pos;
  }
  return dump;
}
