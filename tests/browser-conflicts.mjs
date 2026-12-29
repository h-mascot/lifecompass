import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

// Two live editors sharing one session. Neither tab reloads before its save.
export async function verifyConflicts(
  browser,
  width,
  theme = "light",
  measure,
) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 860 },
    hasTouch: width === 390,
    isMobile: width === 390,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const errors = [],
    conflicts = [];
  const base = process.env.BASE_URL;
  const button = (p, name) => p.getByRole("button", { name, exact: true });
  const click = (p, name) => button(p, name).click();
  const field = (p, name) =>
    p
      .getByLabel(name, { exact: true })
      .and(p.locator("input, select, textarea"));
  const text = (p, name) => p.getByText(name, { exact: true });
  const save = async (p, action = "Save", result = "Saved") => {
    await click(p, action);
    await text(p, result).waitFor();
  };
  const page = async () => {
    const p = await context.newPage();
    p.setDefaultTimeout(8000);
    await p.clock.setFixedTime(new Date("2026-12-29T12:00:00"));
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("response", (r) => {
      if (r.status() === 409) conflicts.push(new URL(r.url()).pathname);
      else if (r.status() >= 400) errors.push(r.status() + " " + r.url());
    });
    p.on("request", (r) => {
      if (!r.url().startsWith(base + "/")) errors.push("external request");
    });
    return p;
  };
  const capture = async (p, label, anchor) => {
    await p.evaluate(() => document.fonts.ready);
    if (anchor)
      await anchor.evaluate((el) => el.scrollIntoView({ block: "center" }));
    else await p.evaluate(() => scrollTo(0, 0));
    assert.equal(
      await p.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      0,
      label,
    );
    assert.doesNotMatch(await p.locator("body").innerText(), /[–—]/);
    if (process.env.COMPASS_SHOTS) {
      const suffix = theme === "light" ? "" : "-dark";
      await p.mouse.move(0, 0);
      await p.screenshot({
        path: join(
          process.env.COMPASS_SHOTS,
          `after-${width}-${label}${suffix}.png`,
        ),
        caret: "hide",
      });
    }
    if (measure) await measure(p, label, width, theme);
  };
  const reload = async (p) => {
    await p.reload();
    await field(p, "Year").waitFor();
  };
  const choose = async (p, label, decision) => {
    const item = p
      .locator(".draftConflict .rule")
      .filter({ has: text(p, label) });
    await click(item, decision);
  };
  const note = async (p) => {
    const area = field(p, "Health & Fitness");
    const box = field(p, "Health & Fitness context");
    if (!(await box.isVisible()))
      await p
        .locator(".ratingLine")
        .filter({ has: area })
        .locator("summary")
        .click();
    const explanation = await box.evaluate(
      (el) =>
        document.getElementById(el.getAttribute("aria-describedby"))?.innerText,
    );
    assert.match(
      explanation,
      /every 2026 reflection for Health & Fitness, including earlier versions/,
    );
    return box;
  };
  try {
    const a = await page(),
      b = await page();
    await a.goto(base + "/auth", { waitUntil: "networkidle" });
    await click(a, "Create account");
    await field(a, "Email").fill(randomUUID() + "@example.test");
    await field(a, "Password").fill(randomUUID());
    await click(a, "Sign up");
    await button(a, "Start reflection").waitFor();
    await b.goto(base + "/dashboard");
    await field(b, "Mode").selectOption("deep");
    await click(a, "Start reflection");
    const wins = "Biggest Accomplishments",
      word = "Word of the Year",
      growth = "Personal Growth",
      work = "Work & Career";
    await field(a, wins).fill("Led a family hike.");
    await field(a, word).fill("Orbit");
    await field(a, "Your Commitment").fill("Protect early mornings for walks.");
    await field(a, "Health & Fitness").selectOption("9");
    await save(a);
    await click(b, "Start reflection");
    await button(b, "Upgrade to ok").waitFor();
    assert.equal(await field(b, word).inputValue(), "Orbit");
    await reload(b);
    await click(b, "Resume Quick");
    await click(b, "Timeline");
    assert.equal(await b.locator(".year .entry").count(), 1);
    await text(b, "4 of 8 answered").first().waitFor();
    await capture(b, "resume");
    await click(b, "Insights");
    await b.locator(".word .source").filter({ hasText: "Orbit" }).waitFor();
    await click(b, "Plan");
    await button(b, "Use this commitment").waitFor();
    await click(b, "Timeline");
    await click(b, "Resume Quick");

    // All three journal write paths preserve both tabs' independent changes.
    for (const [mode, action] of [
      ["Quick", "Finish"],
      ["Just Ok", "Today"],
      ["Deep Think", "Save"],
    ]) {
      if (mode !== "Quick") {
        await click(
          a,
          mode === "Just Ok" ? "Upgrade to ok" : "Upgrade to deep",
        );
        await text(a, mode + " · Current version").waitFor();
        await reload(b);
        await click(b, "Resume " + mode);
      }
      const value = mode === "Quick" ? "8" : mode === "Just Ok" ? "6" : "9";
      const other = mode === "Quick" ? "4" : mode === "Just Ok" ? "5" : "7";
      if (mode === "Deep Think") {
        await field(a, "January").fill("Started a sketchbook.");
        await field(b, "February").fill("Drew the harbour.");
      }
      await field(a, growth).selectOption(value);
      await field(b, work).selectOption(other);
      await save(a);
      if (action === "Today") {
        const dialog = b.waitForEvent("dialog");
        const leave = click(b, "Today");
        await (await dialog).accept();
        await leave;
        await button(b, "Resume Just Ok").waitFor();
      } else await save(b, action);
      await reload(a);
      await click(a, "Resume " + mode);
      assert.equal(await field(a, growth).inputValue(), value);
      assert.equal(await field(a, work).inputValue(), other);
    }
    assert.equal(
      await field(a, "January").inputValue(),
      "Started a sketchbook.",
    );
    assert.equal(await field(a, "February").inputValue(), "Drew the harbour.");
    await capture(a, "merged-months", field(a, "February"));
    await capture(a, "merged-ratings", field(a, work));

    // A shared note changed in an earlier reflection is an overlap, even
    // when the other writer is editing a different score in another version.
    const noteA = await note(a);
    await noteA.fill("December walks helped me recover.");
    await save(a);
    await capture(a, "shared-note", noteA);
    await click(b, "Timeline");
    await b.locator(".year .entry").filter({ hasText: "Quick" }).click();
    const noteB = await note(b);
    await noteB.fill("Hiking helped in April.");
    await field(b, "Health & Fitness").selectOption("8");
    await click(b, "Save");
    const panel = b.locator(".draftConflict");
    await panel.waitFor();
    assert.match(await panel.innerText(), /December walks/);
    assert.equal(await noteB.inputValue(), "Hiking helped in April.");
    await click(b, "Use saved");
    assert.equal(await noteB.inputValue(), "December walks helped me recover.");
    await save(b);
    await reload(b);
    await click(b, "Resume Deep Think");
    assert.equal(await field(b, "Health & Fitness").inputValue(), "9");
    assert.equal(
      await (await note(b)).inputValue(),
      "December walks helped me recover.",
    );

    await field(a, wins).fill("Planted a pear tree.");
    await field(a, word).fill("Space");
    await save(a);
    await field(b, wins).fill("Finished the map.");
    await field(b, word).fill("Light");
    await click(b, "Save");
    await panel.waitFor();
    assert.equal(await panel.locator(".rule").count(), 2);
    assert.equal(await field(b, wins).inputValue(), "Finished the map.");
    assert.equal(await button(b, "Save").isDisabled(), true);
    await text(b, "Unsaved changes").waitFor();
    await capture(b, "conflict", panel);
    await panel.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const lastChoice = await panel.getByRole("button").last().boundingBox();
    const saveBar = await b.locator(".bar").boundingBox();
    assert.ok(
      lastChoice.y + lastChoice.height < saveBar.y,
      "Conflict choice obscured",
    );
    const leaving = b.waitForEvent("dialog");
    const navigate = click(b, "History");
    await (await leaving).dismiss();
    await navigate;
    assert.equal(await field(b, wins).inputValue(), "Finished the map.");
    await choose(b, word, "Use saved");
    assert.equal(await field(b, word).inputValue(), "Space");
    await choose(b, wins, "Keep my edit");
    await field(b, wins).fill("Planted a pear tree.\nFinished the map.");
    await save(b);
    await reload(a);
    await click(a, "Resume Deep Think");
    assert.equal(
      await field(a, wins).inputValue(),
      "Planted a pear tree.\nFinished the map.",
    );

    // A review refresh must not silently approve another writer's edit.
    for (const p of [a, b]) {
      await click(p, "Reviews");
      await click(p, "Year");
      await field(p, "Agent to review").fill("Mira");
    }
    const mandate = "Next mandate";
    await field(a, mandate).fill("Wait for the Friday meeting.");
    await field(b, mandate).fill("Prepare the weekly brief.");
    await save(a, "Save agent review", "Agent review saved");
    await click(b, "Save agent review");
    await panel.waitFor();
    assert.equal(
      await field(b, mandate).inputValue(),
      "Prepare the weekly brief.",
    );
    await capture(b, "mandate-conflict", panel);
    await click(b, "Use saved");
    assert.equal(
      await field(b, mandate).inputValue(),
      "Wait for the Friday meeting.",
    );
    await field(b, mandate).fill("Second draft");
    await field(a, mandate).fill("Check in on Tuesday.");
    await save(a, "Save agent review", "Agent review saved");
    await click(b, "Refresh reviews");
    await panel.waitFor();
    await click(b, "Use saved");
    assert.equal(await field(b, mandate).inputValue(), "Check in on Tuesday.");

    await click(a, "Settings");
    await click(a, "Enable Written goals");
    const evidence = (p) =>
      p.getByRole("textbox", { name: "Evidence for Written goals in 2026" });
    await evidence(a).fill("Write one essay.");
    const saveEvidence = (p) =>
      save(p, "Save evidence", "Written goals evidence saved for 2026");
    await saveEvidence(a);
    await reload(b);
    await click(b, "Settings");
    await evidence(b).fill("Write three essays.");
    await evidence(a).fill("Write five essays.");
    await saveEvidence(a);
    await click(b, "Save evidence");
    await panel.waitFor();
    await capture(b, "evidence-conflict", panel);
    assert.equal(await evidence(b).inputValue(), "Write three essays.");
    await click(b, "Keep my edit");
    await saveEvidence(b);
    await reload(a);
    await click(a, "Settings");
    assert.equal(await evidence(a).inputValue(), "Write three essays.");
    // A sibling refresh must retain the draft even if another tab switched
    // off the source while the writer was typing.
    await evidence(b).fill("Write six essays.");
    await click(a, "Disable Written goals");
    await button(a, "Enable Written goals").waitFor();
    await click(b, "Enable Achievements");
    await b.getByText(/turned off elsewhere/).waitFor();
    assert.equal(await evidence(b).inputValue(), "Write six essays.");
    await click(b, "Enable Written goals");
    await button(b, "Disable Written goals").waitFor();
    assert.equal(await evidence(b).inputValue(), "Write six essays.");
    await evidence(b).fill("Write three essays.");
    assert.equal(await text(b, "Unsaved changes").count(), 0);
    assert.deepEqual(conflicts, [
      "/api/save",
      "/api/save",
      "/api/agent-review",
      "/api/review-evidence",
    ]);
    assert.deepEqual(errors, []);
    console.log(
      width,
      theme,
      "two-tab resume, all three journal save paths, shared note, list, word, mandate, refresh and evidence passed",
    );
  } finally {
    await context.close();
  }
}
