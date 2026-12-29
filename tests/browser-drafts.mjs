import assert from "node:assert/strict";
import { join } from "node:path";

// Run inside browser-v2's populated, signed-in context. Real reload dialogs
// require a user gesture, so every case opens a control before editing.
export async function verifyDrafts(page, width) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const text = (name) => page.getByText(name, { exact: true });
  const status = (name) =>
    page.getByRole("status").filter({ hasText: new RegExp("^" + name + "$") });
  const pending = status("Unsaved changes");
  const reload = async () => {
    await page.reload();
    await page
      .getByRole("button", { name: /^Resume (Quick|Just Ok)$/ })
      .waitFor();
  };
  async function cancel(action, type = "confirm") {
    const dialog = page.waitForEvent("dialog");
    const task = action();
    const prompt = await dialog;
    await prompt.dismiss();
    assert.equal(prompt.type(), type);
    await task;
  }
  const record = async (label, anchor) => {
    if (!process.env.COMPASS_SHOTS) return;
    if (anchor)
      await anchor.evaluate((el) => el.scrollIntoView({ block: "center" }));
    else await page.evaluate(() => scrollTo(0, 0));
    await page.mouse.move(0, 0);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(
        (t) => (document.documentElement.dataset.theme = t),
        theme,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
        0,
        label,
      );
      const suffix = theme === "dark" ? "-dark" : "";
      await page.screenshot({
        path: join(
          process.env.COMPASS_SHOTS,
          `after-${width}-${label}${suffix}.png`,
        ),
        caret: "hide",
      });
    }
    await page.evaluate(
      () => (document.documentElement.dataset.theme = "light"),
    );
  };
  const openYear = async () => {
    await page
      .getByRole("navigation", { name: "Workspace" })
      .getByRole("button", { name: "Reviews", exact: true })
      .click();
    await click("Year");
  };
  const openMira = async () => {
    await openYear();
    await field("Agent to review").fill("Mira");
  };
  const journal = async () => {
    await click("Timeline");
    await page
      .locator(".year")
      .filter({ has: text("2026") })
      .locator(".entry")
      .click();
  };
  const evidence = page.getByRole("textbox", {
    name: "Evidence for Written goals in 2026",
    exact: true,
  });
  const mandate = field("Next mandate");
  await reload();
  await openMira();
  await field("Reliability").selectOption("8");
  await mandate.fill("Keep preparing the Friday brief.");
  await click("Save agent review");
  await status("Agent review saved").waitFor();
  await click("Settings");
  await click("Enable Written goals");
  await evidence.fill("Publish one essay.");
  await click("Save evidence");
  await status("Written goals evidence saved for 2026").waitFor();

  const plan = (label, edit, input, save, changed) => ({
    label,
    open: async () => {
      await click("Plan");
      await click(edit);
    },
    input: page.locator("form [name=" + input + "]"),
    save,
    changed,
    switchRecord: () => click("Cancel"),
    closed: edit,
  });
  const editors = [
    {
      label: "Daily review",
      open: () => click("Today"),
      input: page.locator("[name=did]"),
      save: "Update review",
      success: "Review saved",
      changed: "I walked the last mile.",
      switchRecord: () => page.locator(".week button").first().click(),
    },
    plan(
      "Purpose",
      "Edit purpose",
      "purpose",
      "Save purpose",
      "Write about our coastline.",
    ),
    plan("Long-term aim", "Edit aim", "title", "Save aim", "A book of essays"),
    plan(
      "Yearly goal",
      "Edit year",
      "title",
      "Save goal",
      "Write the first draft",
    ),
    plan(
      "Quarterly goal",
      "Edit quarter",
      "title",
      "Save goal",
      "Find a publisher",
    ),
    ...["Quarterly", "Yearly"].map((kind) => ({
      label: kind + " review",
      open: kind === "Yearly" ? openYear : () => click("Reviews"),
      input: page.locator("textarea[name=next]"),
      save: "Update " + kind.toLowerCase() + " review",
      success: "Saved to history",
      changed: "Ask my editor to read it.",
      switchRecord: () => click("Q1"),
    })),
    {
      label: "Agent performance",
      open: openMira,
      input: mandate,
      save: "Save agent review",
      changed: "Stop preparing the Friday brief.",
      switchRecord: () => field("Agent to review").fill("Leo"),
      success: "Agent review saved",
      extra: async () => {
        await field("Reliability").selectOption("4");
        await record("agent-pending", mandate);
        await cancel(() => click("Q2"));
        await cancel(() => field("Review year").selectOption("2025"));
        assert.equal(await field("Reliability").inputValue(), "4");
      },
    },
    {
      label: "Evidence by source and year",
      open: () => click("Settings"),
      input: evidence,
      save: "Save evidence",
      changed: "Publish three essays.",
      success: "Written goals evidence saved for 2026",
      switchRecord: () => field("Evidence year").fill("2025"),
      extra: async () => {
        await record("evidence-pending", evidence);
        await cancel(() => click("Disable Written goals"));
      },
    },
    {
      label: "Journal answers",
      open: journal,
      input: field("Gratitude"),
      save: "Save",
      success: "Saved",
      changed: "Clear mornings",
    },
    {
      label: "Rating context",
      open: async () => {
        await journal();
        await page
          .locator(".ratingLine")
          .filter({ has: field("Health & Fitness") })
          .locator("summary")
          .click();
      },
      input: field("Health & Fitness context"),
      save: "Save",
      success: "Saved",
      changed: "Walked most mornings.",
    },
    {
      label: "Commitment check",
      open: () => click("Coach"),
      input: page.locator("[name=proposal]"),
      changed: "Write a third essay",
      save: "Check alignment",
      reset: async () => {
        await page
          .locator(".rule strong")
          .filter({ hasText: "Write a third essay" })
          .waitFor();
      },
    },
    {
      label: "Token creation",
      open: () => click("Settings"),
      input: field("Agent name"),
      changed: "Synthetic reader",
      save: "Create token",
      extra: () => field("Read and export reviews").check(),
      reset: async () => {
        await field("New token").waitFor();
        await click("Done");
        await page
          .locator(".entry")
          .getByText("Synthetic reader", { exact: true })
          .waitFor();
      },
    },
  ];
  for (const c of editors) {
    console.log(width, "draft", c.label);
    await reload();
    await c.open();
    const original = await c.input.inputValue();
    await c.input.fill(c.changed);
    await pending.waitFor();
    if (c.success) assert.equal(await status(c.success).count(), 0);
    await cancel(() => click("History"));
    if (c.switchRecord) await cancel(c.switchRecord);
    await cancel(
      () => page.evaluate(() => window.location.reload()),
      "beforeunload",
    );
    assert.equal(await c.input.inputValue(), c.changed);
    await c.input.fill(original);
    assert.equal(await pending.count(), 0, "reverting must clean " + c.label);
    await c.input.fill(c.changed);
    if (c.extra) await c.extra();
    await click(c.save);
    if (c.closed) await button(c.closed).waitFor();
    else if (c.reset) await c.reset();
    else await status(c.success).waitFor();
    assert.equal(await pending.count(), 0, c.label);
    if (c.success) {
      await c.input.fill("After the save");
      await pending.waitFor();
      assert.equal(await status(c.success).count(), 0, c.label);
      await c.input.fill(c.changed);
      assert.equal(await pending.count(), 0);
      assert.equal(await status(c.success).count(), 0);
    }
    await reload();
    await c.open();
    const persisted = c.reset ? "" : c.changed;
    assert.equal(await c.input.inputValue(), persisted, c.label);
    if (c.input === mandate)
      assert.equal(await field("Reliability").inputValue(), "4");
    await c.input.fill("One more edit");
    await pending.waitFor();
    if (c.success) assert.equal(await status(c.success).count(), 0);
    if (c.closed)
      assert.equal(await page.locator(".status:not(:empty)").count(), 0);
    await c.input.fill(persisted);
    assert.equal(await pending.count(), 0);
    await click("History");
    await button("Days").waitFor();
  }

  // Saving a sibling editor cannot clear a separate draft.
  await openMira();
  await mandate.fill("Keep the private draft.");
  await page.locator("textarea[name=next]").fill("Review with a friend.");
  assert.equal(await pending.count(), 2);
  await click("Update yearly review");
  await status("Saved to history").waitFor();
  await cancel(() => click("Today"));
  assert.equal(await mandate.inputValue(), "Keep the private draft.");
  await mandate.fill("Stop preparing the Friday brief.");
  await click("Settings");
  await click("Enable Achievements");
  const other = page.getByRole("textbox", {
    name: "Evidence for Achievements in 2026",
    exact: true,
  });
  await other.fill("Finished my draft.");
  await evidence.fill("Publish five essays.");
  await other.locator("xpath=ancestor::form").getByRole("button").click();
  await status("Achievements evidence saved for 2026").waitFor();
  await cancel(() => click("Today"));
  assert.equal(await evidence.inputValue(), "Publish five essays.");
  await evidence.fill("Publish three essays.");
  await field("Evidence year").fill("2025");
  assert.equal(await status("Achievements evidence saved for 2026").count(), 0);

  await journal();
  const wins = field("Biggest Accomplishments");
  await wins.fill("Made breakfast for my family.");
  await click("Save");
  await status("Saved").waitFor();
  await click("Upgrade to ok");
  await button("Upgrade to deep").waitFor();
  await wins.fill(
    "Made breakfast for my family.\nMade breakfast for my family.\nWrote a new essay.",
  );
  await click("Save");
  await status("Saved").waitFor();
  await click("Timeline");
  await page
    .locator(".year")
    .filter({ has: text("2026") })
    .getByText("quick", { exact: false })
    .first()
    .click();
  await wins.fill("A separate draft.");
  await cancel(() => click("Open Just Ok"));
  assert.equal(await wins.inputValue(), "A separate draft.");
  await wins.fill("Made breakfast for my family.");
  await click("Open Just Ok");
  await button("Upgrade to deep").waitFor();
  assert.match(await wins.inputValue(), /new essay/);
  await reload();
  await click("Timeline");
  assert.equal(
    await page
      .locator(".year")
      .filter({ has: text("2026") })
      .locator(".entry")
      .count(),
    2,
  );
  const timeline = page.locator(".year").filter({ has: text("2026") });
  assert.equal(
    await timeline.getByText("Current version", { exact: true }).count(),
    1,
  );
  assert.equal(await timeline.getByText(/Earlier version/).count(), 1);
  await record("upgrade-timeline");
  await click("Search");
  await page.getByPlaceholder("Search answers").fill("Attention");
  await click("Find");
  await text("Just Ok · Current version").waitFor();
  assert.equal(await page.locator(".searchHit").count(), 2);
  await record("upgrade-search");
  await click("Insights");
  const win = page.locator(".source").filter({ hasText: "Made breakfast" });
  assert.equal(await win.count(), 1);
  await record("unique-wins");
  await win.click();
  await button("Upgrade to deep").waitFor();
  assert.match(await wins.inputValue(), /new essay/);
  console.log(
    width,
    editors.length,
    "draft cases, independent saves and repeat upgrade passed",
  );
}
