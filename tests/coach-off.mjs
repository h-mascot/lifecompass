import assert from "node:assert/strict";
import { client, issue, session } from "./mcp-client.mjs";

// Run against both an unlisted user and a server without any model settings.
export async function verifyOff(user, agent) {
  const today = "2026-12-29";
  const read = async (name, body, status = 200) => {
    const response = await session(user, name, body);
    assert.equal(response.status, status, name);
    return name.endsWith("=md") ? response.text() : response.json();
  };
  const { plan, revision, configured } = await read("plan");
  assert.equal(configured, false);
  await read("plan", { revision, kind: "consent", value: true }, 400);
  const proposal = "Take a walk";
  const attempt = { revision, today, proposal, useModel: true, optIn: true };
  assert.deepEqual(await read("coach", attempt, 403), {
    error: "Model coaching is off.",
  });
  for (const name of ["check_alignment", "get_recommendations", "check_drift"])
    await agent.denied(
      name,
      { today, revision, ...(name === "check_alignment" && { proposal }) },
      /Model coaching is off/,
    );
  const target = {
    year: 2026,
    agent_name: "Guide",
    question_id: "reliability",
  };
  assert.deepEqual(await read("run-assessment", target, 403), {
    error: "Model coaching is off.",
  });
  await agent.denied("run_assessment", target, /Model coaching is off/);
  assert.deepEqual((await agent.ok("get_plan")).plan, plan);

  const evidence = ["p"];
  const idea = {
    proposalId: "p",
    date: today,
    text: proposal,
    verdict: "misaligned",
    reason: "LegacyRuleVerdict",
    evidence,
    model: true,
  };
  const step = {
    date: today,
    text: "LegacyRuleQuestion",
    nextStep: "Walk on Friday",
    status: "accepted",
    evidence,
    recorded: true,
  };
  const dismissed = {
    ...step,
    status: "dismissed",
    nextStep: "LegacyRuleStep",
  };
  const importer = client(
    await issue(user, [
      "journal:import",
      "reviews:write",
      "plan:write",
      "daily:write",
      "periods:write",
      "recommendations:write",
    ]),
  );
  const restore = async () => {
    const archive = JSON.stringify({
      reflections: [
        { id: "off", year: 2022, mode: "quick", period: "year_end" },
      ],
      compass: {
        version: 2,
        plan: { ...plan, proposals: [idea], decisions: [step, dismissed] },
      },
    });
    await importer.ok("import_journal", { archive });
  };
  await restore();
  idea.reason += "2";
  step.text += "2";
  dismissed.text += "2";
  await restore();
  const current = await read("plan");
  assert.equal(current.plan.proposals[0].text, proposal);
  assert.equal(current.plan.decisions.length, 1);
  assert.equal(current.plan.decisions[0].nextStep, step.nextStep);
  const saved = await read("plan", {
    revision: current.revision,
    kind: "decision",
    value: { ...current.plan.decisions[0], status: "done" },
  });
  assert.equal(saved.plan.decisions[0].status, "done");
  const archive = await read("export");
  assert.ok(
    archive.value_history.some(
      (row) => row.kind === "proposals" && row.token_id && row.replaced_at,
    ),
  );
  for (const response of [
    current,
    saved,
    archive,
    await read("export?format=md"),
    await agent.ok("get_plan"),
    await agent.ok("export_journal"),
    await agent.ok("get_period_review", { period: "2026" }),
  ])
    assert.doesNotMatch(JSON.stringify(response), /LegacyRule|misaligned/);
}

export async function verifyOffScreen(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Coach").click();
  await page.getByText("No coaching records yet").waitFor();
  await page.getByText("Model coaching is off", { exact: true }).waitFor();
  for (const label of [
    "Allow model coaching",
    "Turn off model coaching",
    "Ask the model",
    "Check alignment",
    "Assess with coach",
  ])
    assert.equal(await button(label).count(), 0);
  assert.equal(await page.locator("[name=proposal],.suggestion").count(), 0);
  await button("Manage agent access").click();
  await button("Create token").waitFor();
  assert.equal(await page.locator('input[name="scope"]').count(), 14);
  for (const scope of [
    "alignment:check",
    "drift:read",
    "recommendations:read",
    "assessment:run",
  ])
    assert.equal(await page.locator('input[value="' + scope + '"]').count(), 0);
  await button("Enable Written goals").click();
  await button("Disable Written goals").waitFor();
  assert.equal(await page.getByLabel("Evidence year").count(), 0);
  assert.equal(await page.locator('textarea[name="excerpt"]').count(), 0);
  assert.equal(await button("Save evidence").count(), 0);
  await button("Disable Written goals").click();
  await button("Enable Written goals").waitFor();
  await button("Today").click();
}

// A failed refresh must clear an earlier answer and preserve the proposal draft.
export async function verifyFailure(context) {
  const page = await context.newPage();
  try {
    page.setDefaultTimeout(6000);
    await page.clock.setFixedTime(new Date("2026-12-29T12:00:00"));
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click();
    await page.goto(process.env.BASE_URL + "/dashboard", {
      waitUntil: "networkidle",
    });
    await click("Coach");
    await click("Ask the model");
    await page.locator(".suggestion").first().waitFor();
    const draft = page.locator("[name=proposal]");
    await draft.fill("Simulate failed model call");
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/api/coach"),
    );
    await click("Check alignment");
    assert.equal((await response).status(), 503);
    await page
      .getByText("Coach unavailable. Try again later.", { exact: true })
      .waitFor();
    assert.equal(await draft.inputValue(), "Simulate failed model call");
    assert.equal(await page.locator(".suggestion").count(), 0);
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /Where you drifted|Local review|What stands out|No clear gap|Check a commitment.*aligned ·/is,
    );
  } finally {
    await page.close();
  }
}
