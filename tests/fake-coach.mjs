import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

export function findings(packet) {
  const { days, goals, aims, proposals, v1Answers } = packet;
  const goal = goals.at(-1) ?? aims[0];
  const note = days.find((d) => d.note?.includes("late call"))?.note;
  const record = v1Answers.find((a) => a.id.startsWith("coach:"));
  const evidence = [goal?.id, record?.id, days[0]?.id].filter(Boolean);
  return {
    drift:
      goal && days.length
        ? [
            {
              targetId: goal.id,
              kind: "stalled",
              since: days[0].date,
              summary: "The model noticed a short session.",
              evidence,
            },
          ]
        : [],
    alignment: proposals.map((p) => ({
      proposalId: p.id,
      verdict: "aligned",
      reason: "This fits your stated priorities.",
      evidence,
    })),
    recommendations: [
      {
        text: note
          ? "You wrote " + note + " What would help?"
          : "What time can you protect?",
        nextStep:
          "Reserve 20 minutes tomorrow for " +
          (days.filter((d) => d.goalIds.length).length + 1) +
          " pages.",
        evidence: [
          ...evidence,
          ...days.filter((d) => d.note === note).map((d) => d.id),
        ],
      },
    ],
  };
}
export async function fakeCoach() {
  const url = new URL(process.env.COACH_BASE_URL);
  assert.equal(url.hostname, "127.0.0.1");
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const packet = JSON.parse(JSON.parse(body).messages[1].content);
    if (packet.proposals[0]?.text === "Simulate failed model call")
      return res.writeHead(503).end();
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(findings(packet)) } }],
      }),
    );
  });
  server.listen(Number(url.port), url.hostname);
  await once(server, "listening");
  return () => {
    server.close();
    server.closeAllConnections();
  };
}
