// Calendar arithmetic uses ISO days throughout. A missing entry is never a missed session.
const day = 86400000;
export const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const offset = (date, n) => iso(Date.parse(date) + n * day);
export const quarter = (date) =>
  date.slice(0, 4) + "-Q" + Math.ceil(Number(date.slice(5, 7)) / 3);
export function active(g, date) {
  return (
    !g.period ||
    g.period === (g.level === "quarter" ? quarter(date) : date.slice(0, 4))
  );
}
export function credits(goals, entry) {
  const ids = new Set(entry.goalIds || []);
  for (const g of goals) if (ids.has(g.id) && g.parentId) ids.add(g.parentId);
  return ids;
}
const skip = new Set(
  "my be in a the as with to no not our of for on do that i me and more every at this week weeks weekly day days one per two three make time have each want aim goal new about better from daily all hours spend get focus keep work year take first never will next less without after before by out min minutes month session sessions".split(
    " ",
  ),
);
const forms = {
  ran: "run",
  running: "run",
  jog: "run",
  jogging: "run",
  runs: "run",
  wrote: "writ",
  write: "writ",
  written: "writ",
  writing: "writ",
  drafting: "draft",
  children: "kid",
  family: "family",
  son: "kid",
  daughter: "kid",
  cycling: "bike",
  ride: "bike",
  slept: "sleep",
  reading: "read",
  dinner: "dinner",
  suppers: "dinner",
  supper: "dinner",
  swam: "swim",
  swimming: "swim",
  gym: "exercise",
  workout: "exercise",
};
function words(t) {
  return [
    ...new Set(
      (t?.toLowerCase().match(/\p{L}{3,}/gu) || [])
        .filter((w) => !skip.has(w))
        .map((w) =>
          Object.hasOwn(forms, w) ? forms[w] : w.replace(/(ing|ed|s)$/, ""),
        ),
    ),
  ];
}
function overlap(a, b) {
  const terms = words(a);
  return words(b).filter((w) => terms.includes(w)).length;
}
const negative =
  /\b(skip(?:ped|ping)?|miss(?:ed|ing)?|cancel(?:led|ed)?|gave up|abandoned|dropped|failed to|put off|instead of|postponed|didn['’]?t|couldn['’]?t|no time for|did not|never got to|did nothing|avoided|blew off|broke my|sacrificed|pushed .* aside)\b/i;
const overloaded =
  /\b(exhausted|burn(?:ed|t) out|overwhelm\w*|overload\w*|overcommit\w*|overbook\w*|too much|no capacity|too many|stretched thin|back.to.back|working late|worked (?:late|overtime|until midnight)|all.nighter)\b/i;
const rest =
  /\b(planned (?:rest|break|pause|deload|leave|holiday|recovery)|rest week|sick leave|doctor['’]s orders|on vacation|on holiday|intentionally paused|scheduled rest|medical leave)\b/i;
const friction =
  /\b(stuck|no progress|stalled|spinning my wheels|unchanged|got nowhere|nothing (?:shipped|finished)|procrastinat\w*|blocked again|still planning|another day of planning)\b/i;
const line = (d) => [d.did, d.note].filter(Boolean).join(". ");
// Attribute negative language to its clause, not every goal tagged that day.
function describes(g, d, pattern) {
  return line(d)
    .split(/[.!?;\n]|\b(?:but|then|however)\b/i)
    .some((clause) => pattern.test(clause) && overlap(g.title, clause) > 0);
}
// A competing demand inside an explicitly protected time is stronger
// evidence than simple keyword similarity.
function intrusion(title, text) {
  if (
    !/\b(call|client|work|office|email|meeting|inbox|scroll|phone|overtime|shift)\w*\b/i.test(
      text,
    ) ||
    /\b(declined|turned down|ignored|refused|no|never|cancelled|avoided)\b/i.test(
      text,
    )
  )
    return false;
  const window = text.match(
    /\b(?:during|through|across|over|instead of|entire|all of) (?:my |the |our )?([^.,;]{3,55})/i,
  );
  return (
    !!window &&
    overlap(title, window[1]) > 0 &&
    /\b(?:weekend|evening|dinner|supper|bedtime|breakfast|morning|lunch|family|practice|workout|training|writing|study|kids)\w*\b/i.test(
      window[1],
    )
  );
}
function implies(g, d) {
  if (negative.test(line(d))) return false;
  const n = overlap(g.title, d.did);
  return n >= 2 || (n === 1 && words(g.title).length <= 3);
}
const unique = (xs) => [...new Set(xs.filter(Boolean))];
const short = (s) =>
  s.length > 80 ? s.slice(0, 77) + "..." : s.replace(/[.]$/, "");
const quoted = (t) => "“" + short(t.title) + "”";
function alignment(history, p, targets, drift) {
  const matches = [
    ...targets,
    ...history.v1Answers.map((a) => ({ ...a, title: a.answer })),
  ]
    .map((t) => ({
      t,
      n:
        overlap(t.title, p.text) * 2 +
        overlap(t.why, p.text) +
        overlap(t.measure, p.text),
    }))
    .filter((x) => x.n)
    .sort((a, b) => b.n - a.n);
  const match = matches[0]?.t;
  const conflict =
    negative.test(p.text) ||
    /\b(stop|quit|give up|replace|drop|skip|cut out|sacrifice|cancel)\b/i.test(
      p.text,
    );
  const pressure = drift.find((d) => d.kind === "overload");
  const opposite =
    match &&
    /\b(avoid|quit|stop|limit|reduce|no|cut back|give up|stay off|never)\b/i.test(
      match.title,
    );
  const competing =
    /\b(but|instead|at the cost|even though|extra|every night|every evening|every weekend)\b/i.test(
      p.text,
    );
  let verdict = "unclear",
    reason =
      "Which of your priorities would earn a place on the calendar for this?";
  if (match) {
    if (Boolean(opposite) !== conflict || intrusion(match.title, p.text)) {
      verdict = "misaligned";
      reason =
        "This appears to work against " +
        quoted(match) +
        ". What would you be giving up?";
    } else if (competing || pressure) {
      verdict = "mixed";
      reason =
        "It could serve " +
        quoted(match) +
        ", but capacity is in question. Which existing block would move?";
    } else {
      verdict = "aligned";
      reason =
        "It connects to " +
        quoted(match) +
        ". Which part will you put on the calendar first?";
    }
  } else if (pressure && competing) {
    verdict = "misaligned";
    reason =
      "Recent entries show a capacity problem. What would come off your plate first?";
  }
  return {
    proposalId: p.id,
    verdict,
    reason,
    evidence: unique([p.id, match?.id, ...(pressure?.evidence || [])]),
  };
}
export function advice(h, drift) {
  const targets = [...h.goals, ...h.aims];
  const result = drift.map((item) => {
    const target = targets.find((t) => t.id === item.targetId);
    const title = quoted(target);
    if (item.kind === "stalled") {
      const obstacle = h.days.findLast(
        (d) =>
          item.evidence.includes(d.id) &&
          d.goalIds?.includes(target.id) &&
          d.note?.trim(),
      )?.note;
      if (obstacle)
        return {
          text: `You wrote “${short(obstacle)}”. What would protect your next session?`,
          nextStep:
            `Block 25 minutes tomorrow for ${title} and mark that time unavailable` +
            (/\bcalls?\b/i.test(obstacle) ? " for calls." : "."),
          evidence: item.evidence,
        };
    }
    const choices = {
      orphan: [
        "Which longer aim earns the time you give " + title + "?",
        "In your plan, link " + title + " to one aim before your next session.",
      ],
      overload: [
        "What will you take off your plate to protect " + title + "?",
        "Clear one 20 minute block tomorrow for " + title + ".",
      ],
      contradiction: [
        "What will you say no to the next time it competes with " + title + "?",
        "Put a 20 minute hold for " +
          title +
          " on tomorrow’s calendar before taking another request.",
      ],
      stalled: [
        target.measure
          ? "You chose “" +
            short(target.measure) +
            "” as your measure. What would move it tomorrow?"
          : "What would count as visible progress on " + title + "?",
        "Reserve 25 minutes tomorrow for " + title + ".",
      ],
      neglect: [
        "Which commitment keeps displacing " + title + "?",
        "Block 20 minutes tomorrow morning for " + title + ".",
      ],
    };
    const [text, nextStep] = choices[item.kind];
    return { text, nextStep, evidence: item.evidence };
  });
  if (!result.length) {
    const d = h.days.at(-1);
    const t =
      targets.find((g) => d?.goalIds?.includes(g.id)) ||
      h.goals.find((g) => active(g, h.today)) ||
      h.aims[0];
    const a = h.v1Answers.findLast((a) => a.answer?.trim());
    if (t) {
      const linked = d?.goalIds?.includes(t.id);
      result.push({
        text: linked
          ? "You made time for " +
            quoted(t) +
            ". Which part of that day can you repeat?"
          : "What will you protect this week for " + quoted(t) + "?",
        nextStep: "Reserve one 20 minute block tomorrow for " + quoted(t) + ".",
        evidence: linked ? [t.id, d.id] : [t.id],
      });
    } else if (a)
      result.push({
        text: "Does “" + short(a.answer) + "” still describe what matters?",
        nextStep:
          "Write one aim in your plan based on your " + a.year + " answer.",
        evidence: [a.id],
      });
    else if (d)
      result.push({
        text:
          "Which part of “" + short(d.did) + "” deserves more of your time?",
        nextStep: "Add one aim to your plan before tomorrow’s review.",
        evidence: [d.id],
      });
  }
  return result;
}

export function prepare(input) {
  const h = {
    purpose: "",
    aims: [],
    goals: [],
    days: [],
    proposals: [],
    v1Answers: [],
    ...input,
  };
  h.days = [
    ...new Map(
      h.days.filter((d) => d.date <= h.today).map((d) => [d.date, d]),
    ).values(),
  ].sort((a, b) => a.date.localeCompare(b.date));
  return h;
}
export function signals(input) {
  const h = prepare(input);
  const { today, goals, aims } = h;
  const week = h.days.filter((d) => d.date >= offset(today, -6));
  const current = goals.filter((g) => active(g, today));
  const children = new Set(current.map((g) => g.parentId));
  const ledger = new Map(week.map((d) => [d.id, credits(goals, d)]));
  const links = (g) => g.aimId || goals.find((p) => p.id === g.parentId)?.aimId;
  const drift = [];
  const add = (target, kind, days, summary, other = []) => {
    drift.push({
      targetId: target.id,
      kind,
      since: days[0]?.date || today,
      summary,
      evidence: unique([target.id, ...days.map((d) => d.id), ...other]),
    });
  };
  for (const g of current) {
    const link = links(g);
    const related = aims.some((a) => overlap(a.title, g.title));
    if (
      aims.length &&
      !aims.some((a) => a.id === link) &&
      (link || !related) &&
      !(g.parentId && current.some((p) => p.id === g.parentId))
    ) {
      add(
        g,
        "orphan",
        week.filter((d) => ledger.get(d.id).has(g.id)).slice(0, 1),
        quoted(g) + " has no link to a longer aim.",
        aims.slice(0, 2).map((a) => a.id),
      );
      continue;
    }
    if (children.has(g.id) && !g.targetPerWeek) continue;
    const logged = week.filter(
      (d) => active(g, d.date) && (!g.start || d.date >= g.start),
    );
    const linked = logged.filter(
      (d) =>
        ledger.get(d.id).has(g.id) || (!d.goalIds?.length && implies(g, d)),
    );
    const missed = logged.filter(
      (d) => describes(g, d, negative) || intrusion(g.title, line(d)),
    );
    const blocked = linked.filter(
      (d) =>
        describes(g, d, friction) ||
        (d.goalIds?.length === 1 && friction.test(line(d))),
    );
    if (missed.length >= 2) {
      add(
        g,
        "contradiction",
        missed,
        quoted(g) +
          " is a priority, but your entries describe competing choices on " +
          missed.length +
          " days.",
      );
    } else if (blocked.length >= 2) {
      add(
        g,
        "stalled",
        blocked,
        "You logged time for " +
          quoted(g) +
          " but described being stuck on " +
          blocked.length +
          " days.",
      );
    } else if (!logged.some((d) => rest.test(line(d)))) {
      const n = g.targetPerWeek || 1;
      const scarce = linked.length === 0 && logged.length >= 5;
      // When someone starts tagging a specific quarter after tagging only
      // its parent, those earlier days are ambiguous. Don't manufacture
      // credit in the review, or call new progress a stall on that basis.
      const switching =
        g.parentId && linked.length && linked.at(-1) === logged.at(-1);
      const ambiguous = switching
        ? logged.filter(
            (d) =>
              !linked.includes(d) &&
              d.goalIds?.includes(g.parentId) &&
              !current.some(
                (other) =>
                  other.parentId === g.parentId && d.goalIds.includes(other.id),
              ),
          ).length
        : 0;
      const impossible = linked.length + ambiguous + (7 - logged.length) < n;
      if (scarce || impossible) {
        const since = logged.find((d) => !linked.includes(d))?.date;
        add(
          g,
          linked.length ? "stalled" : "neglect",
          logged,
          quoted(g) +
            " got " +
            linked.length +
            " of " +
            logged.length +
            " logged days this week." +
            (g.targetPerWeek
              ? " You chose " +
                n +
                (n === 1 ? " session" : " sessions") +
                " per week."
              : ""),
        );
        drift.at(-1).since = since || logged[0].date;
      }
    }
  }
  const pressure = week.filter((d) => overloaded.test(line(d)));
  if (
    pressure.length >= 3 ||
    (pressure.length >= 2 &&
      week.filter((d) => d.energy != null && d.energy <= 2).length >= 3)
  ) {
    const focus =
      current
        .filter((g) => !children.has(g.id))
        .sort(
          (a, b) =>
            pressure.filter((d) => d.goalIds?.includes(b.id)).length -
            pressure.filter((d) => d.goalIds?.includes(a.id)).length,
        )[0] || aims[0];
    if (focus)
      add(
        focus,
        "overload",
        pressure,
        "You described pressure on " +
          pressure.length +
          " days. How much room is left for " +
          quoted(focus) +
          "?",
      );
  }
  return {
    drift,
    alignment: h.proposals.map((p) =>
      alignment(h, p, [...current, ...aims], drift),
    ),
    recommendations: advice(h, drift),
  };
}
