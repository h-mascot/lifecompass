import assert from "node:assert/strict";
import { join } from "node:path";

// Two live editors sharing one session. Neither tab reloads before its save.
export async function verifyConflicts(
  context,
  width,
  theme = "light",
  measure,
) {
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
    await p.clock.setFixedTime(new Date("2027-12-29T12:00:00"));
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
  const note = async (p, year = 2027) => {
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
      new RegExp(
        "every " +
          year +
          " reflection for Health & Fitness, including earlier versions",
      ),
    );
    return box;
  };
  const a = await page(),
    b = await page();
  const entries = b
    .locator(".year")
    .filter({ has: text(b, "2027") })
    .locator(".entry");
  try {
    await a.goto(base + "/dashboard");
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
    assert.equal(await entries.count(), 1);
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
    await entries.filter({ hasText: "Quick" }).click();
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
      p.getByRole("textbox", { name: "Evidence for Written goals in 2027" });
    await evidence(a).fill("Write one essay.");
    const saveEvidence = (p) =>
      save(p, "Save evidence", "Written goals evidence saved for 2027");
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
    const get = async (path) => {
      const response = await context.request.get(base + "/api/" + path);
      assert.equal(response.status(), 200);
      return response.json();
    };
    const post = async (path, data) => {
      const response = await context.request.post(base + "/api/" + path, {
        headers: { origin: base },
        data,
      });
      assert.equal(response.status(), 200, path);
      return response.json();
    };
    const both = async (action) => Promise.all([a, b].map((p) => action(p)));
    const input = (p, key) => p.locator("form [name=" + key + "]");
    const nav = (p, label) =>
      click(p.getByRole("navigation", { name: "Workspace" }), label);
    const openYear = async (p) => {
      await nav(p, "Reviews");
      await click(p, "Year");
      await field(p, "Agent to review").fill("Mira");
    };
    // The other tab can change a different answer in the same review.
    await both(reload);
    await both(openYear);
    await field(a, "Delivery").fill("Arranged the interviews.");
    await field(a, "Judgment").fill("Balanced the schedule.");
    await field(b, "Reliability").selectOption("8");
    const saveMira = (p) => save(p, "Save agent review", "Agent review saved");
    await saveMira(a);
    await saveMira(b);
    const mira = async () =>
      (await get("review-data")).performance.find(
        (r) => r.year === 2027 && r.agent_name === "Mira",
      ).answers;
    assert.deepEqual(await mira(), {
      delivery: "Arranged the interviews.",
      judgment: "Balanced the schedule.",
      mandate: "Check in on Tuesday.",
      reliability: 8,
    });
    for (const label of ["Delivery", "Judgment", mandate])
      await field(b, label).fill("");
    await field(b, "Reliability").selectOption("4");
    await saveMira(b);
    await reload(b);
    await openYear(b);
    assert.deepEqual(await mira(), {
      delivery: "",
      judgment: "",
      mandate: "",
      reliability: 4,
    });
    for (const label of ["Delivery", "Judgment", mandate])
      assert.equal(await field(b, label).inputValue(), "");
    await capture(b, "cleared-agent", field(b, mandate));

    await both(reload);
    await both((p) => click(p, "Settings"));
    const otherEvidence = a.getByRole("textbox", {
      name: "Evidence for Achievements in 2027",
    });
    await otherEvidence.fill("Ran a workshop.");
    await evidence(b).fill("Publish an essay.");
    await save(
      otherEvidence.locator("xpath=ancestor::form"),
      "Save evidence",
      "Achievements evidence saved for 2027",
    );
    const goalsForm = evidence(b).locator("xpath=ancestor::form");
    await save(
      goalsForm,
      "Save evidence",
      "Written goals evidence saved for 2027",
    );
    await reload(a);
    await click(a, "Settings");
    assert.equal(await otherEvidence.inputValue(), "Ran a workshop.");
    assert.equal(await evidence(a).inputValue(), "Publish an essay.");
    await evidence(b).fill("");
    await save(
      goalsForm,
      "Save evidence",
      "Written goals evidence saved for 2027",
    );
    await reload(b);
    await click(b, "Settings");
    assert.equal(await evidence(b).inputValue(), "");
    console.log(
      width,
      "agent and evidence independent changes, overlap and clearing passed",
    );

    // Tokens are newly issued records, even for the same agent. Do not
    // capture the one-time credentials in assertions, logs or screenshots.
    const issue = async (p, name) => {
      await field(p, "Agent name").fill(name);
      await field(p, "Read and export reviews").check();
    };
    const create = async (p) => {
      await click(p, "Create token");
      await field(p, "New token").waitFor();
      await click(p, "Done");
      await field(p, "Agent name").waitFor();
      assert.equal(await field(p, "Agent name").inputValue(), "");
    };
    for (const name of ["Archive helper", "Journal helper"]) {
      await issue(a, "Journal helper");
      await issue(b, name);
      await create(a);
      assert.equal(await field(b, "Agent name").inputValue(), name);
      await create(b);
    }
    const helpers = (await get("agent-tokens")).tokens.filter((t) =>
      t.agent.endsWith(" helper"),
    );
    assert.equal(new Set(helpers.map((t) => t.id)).size, 4);
    assert.equal(helpers.filter((t) => t.agent === "Journal helper").length, 3);
    console.log(width, "independent and same-name token submissions passed");

    // Seed one linked plan in this synthetic account. Use the legacy client
    // for setup so that the UI saves below exercise a separate contract.
    const plan = async () => (await get("plan")).plan;
    const write = async (kind, value) =>
      post("plan", { kind, value, revision: (await get("plan")).revision });
    if ((await get("plan")).optIn) await write("consent", false);
    await write("purpose", "Tell our family stories.");
    const aim = (
      await write("aim", {
        title: "Record our history",
        why: "For the children",
        area: "family",
        horizon: "2030-12-31",
      })
    ).plan.aims.at(-1);
    const yearly = {
      title: "Record twelve stories",
      aimId: aim.id,
      level: "year",
      period: "2027",
      parentId: null,
      measure: "One each month",
      targetPerWeek: null,
    };
    const goal = (await write("goal", yearly)).plan.goals.at(-1);
    await write("goal", {
      ...yearly,
      title: "Finish three interviews",
      level: "quarter",
      period: "2027-Q4",
      parentId: goal.id,
    });
    const date = "2027-12-29",
      day = {
        date,
        did: "Recorded a story.",
        note: "A noisy room.",
        energy: 4,
        goalIds: [goal.id],
      };
    await write("day", { ...day, date: "2027-12-24", did: "Wrote to Sam." });
    await write("day", day);
    for (const period of ["2027", "2027-Q4"])
      await write("review", {
        period,
        reflection: "Met each month.",
        next: "Invite Sam.",
      });
    const editors = [
      {
        name: "day",
        tab: "Today",
        key: "did",
        other: "note",
        button: "Update review",
        done: "Review saved",
      },
      {
        name: "purpose",
        tab: "Plan",
        key: "purpose",
        open: "Edit purpose",
        button: "Save purpose",
      },
      {
        name: "aim",
        tab: "Plan",
        key: "title",
        other: "why",
        open: "Edit aim",
        button: "Save aim",
      },
      {
        name: "year",
        tab: "Plan",
        key: "title",
        other: "measure",
        open: "Edit year",
        button: "Save goal",
      },
      {
        name: "quarter",
        tab: "Plan",
        key: "title",
        other: "measure",
        open: "Edit quarter",
        button: "Save goal",
      },
      ...["quarterly", "yearly"].map((kind) => ({
        name: kind,
        tab: "Reviews",
        key: "reflection",
        other: "next",
        button: "Update " + kind + " review",
        done: "Saved to history",
      })),
    ];
    for (const c of editors) {
      const open = async (p) => {
        await reload(p);
        await nav(p, c.tab);
        if (c.open) await click(p, c.open);
        if (c.name === "yearly") await click(p, "Year");
        await input(p, c.key).waitFor();
      };
      const submit = async (p) => {
        await click(p, c.button);
        if (c.open) await button(p, c.open).waitFor();
        else await text(p, c.done).waitFor();
      };
      const first = "Interview my parents this " + c.name + ".";
      const second = c.tab === "Reviews" ? "Save a recording for Sam." : "";
      await both(open);
      await input(a, c.key).fill(first);
      if (c.other) await input(b, c.other).fill(second);
      else await input(b, c.key).fill("Preserve our stories.");
      if (!c.other) {
        await input(a, c.key).fill("Tell our family stories.");
        await click(a, "Cancel");
        await nav(a, "Today");
        await input(a, "note").fill("Found a quiet room.");
        await save(a, "Update review", "Review saved");
      } else await submit(a);
      await submit(b);
      await both(open);
      assert.equal(
        await input(b, c.key).inputValue(),
        c.other ? first : "Preserve our stories.",
      );
      if (c.other) assert.equal(await input(b, c.other).inputValue(), second);
      if (c.name === "day") {
        assert.equal(
          (await plan()).days.find((d) => d.date === date).energy,
          4,
        );
        await capture(b, "day-merged", input(b, c.key));
      }
      const theirs = "Record a conversation with Nina.",
        mine = "Ask Sam to tell a story.";
      await input(a, c.key).fill(theirs);
      await input(b, c.key).fill(mine);
      await submit(a);
      const before = await get("plan");
      await click(b, c.button);
      await panel.waitFor();
      assert.ok(await button(b, c.button).isDisabled());
      assert.equal(await input(b, c.key).inputValue(), mine);
      assert.ok((await panel.innerText()).includes(theirs));
      assert.ok((await panel.innerText()).includes(mine));
      assert.deepEqual(await get("plan"), before);
      await capture(b, c.name + "-conflict", panel);
      const useSaved = c.name === "yearly";
      await click(panel, useSaved ? "Use saved" : "Keep my edit");
      await submit(b);
      await open(a);
      assert.equal(
        await input(a, c.key).inputValue(),
        useSaved ? theirs : mine,
      );
      console.log(width, c.name, "independent and overlapping edits passed");
    }
    assert.deepEqual(
      conflicts.slice(4),
      editors.map(() => "/api/plan"),
    );
    // Commitment checks append. Even matching proposals have distinct
    // results, and stale snapshots can't block a check or drop a daily note.
    await write("consent", true);
    await both(reload);
    await nav(b, "Coach");
    const check = async (p, value) => {
      await click(p, "Check alignment");
      await p
        .locator(".rule strong")
        .filter({ hasText: value })
        .first()
        .waitFor();
      assert.equal(await input(p, "proposal").inputValue(), "");
    };
    const idea = "Meet Nina on Wednesday.";
    await input(b, "proposal").fill(idea);
    await input(a, "note").fill("The room was busy.");
    await save(a, "Update review", "Review saved");
    await check(b, idea);
    await nav(a, "Coach");
    const same = "Keep Friday free for interviews.";
    await both((p) => input(p, "proposal").fill(same));
    await check(a, same);
    await check(b, same);
    const latest = await plan();
    assert.equal(
      latest.days.find((d) => d.date === date).note,
      "The room was busy.",
    );
    assert.deepEqual(
      latest.proposals.slice(-3).map((x) => x.text),
      [idea, same, same],
    );
    assert.equal(
      new Set(latest.proposals.slice(-3).map((x) => x.proposalId)).size,
      3,
    );
    console.log(
      width,
      "commitment check, unrelated daily edit and overlapping submissions passed",
    );

    await nav(a, "History");
    await a.locator(".entry").filter({ hasText: "Wrote to Sam." }).click();
    assert.equal(await field(a, "Review date").inputValue(), "2027-12-24");
    await nav(a, "Coach");
    await nav(a, "Today");
    assert.equal(await field(a, "Review date").inputValue(), date);
    if (width === 390) {
      await click(a, "Write");
      assert.ok(
        await input(a, "did").evaluate((el) => document.activeElement === el),
      );
    }
    await nav(a, "Reviews");
    await click(a, "Year");
    await field(a, "Review year").selectOption("2026");
    await click(a, "Open full yearly journal");
    assert.equal(await field(a, "Year").inputValue(), "2026");
    await click(a, "Import");
    const archive = (year) => ({
      name: "archive-" + year + ".json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          reflections: [
            {
              id: "import" + year,
              year,
              mode: "quick",
              responses: { gratitude: "A kind neighbour." },
            },
          ],
        }),
      ),
    });
    await field(a, "Journal file").setInputFiles(archive(2019));
    await click(a, "Import file");
    await a.getByText(/conflicts merged/).waitFor();
    await field(a, "Journal file").setInputFiles(archive(2018));
    assert.equal(await a.getByText(/conflicts merged/).count(), 0);
    assert.ok(!(await get("journal")).reflections.some((r) => r.year === 2018));

    // Independent shared notes and clearing across every journal text control.
    await both(reload);
    await both((p) => click(p, "Resume Deep Think"));
    await (await note(a)).fill("Walking after lunch.");
    const workNote = field(b, "Work & Career context");
    await b
      .locator(".ratingLine")
      .filter({ has: field(b, work) })
      .locator("summary")
      .click();
    await workNote.fill("First full year.");
    await save(a);
    await save(b);
    assert.equal(await (await note(b)).inputValue(), "Walking after lunch.");
    const lists = b.locator('textarea[placeholder="One thought per line"]');
    assert.equal(await lists.count(), 8);
    const lines = Array.from({ length: 50 }, (_, i) => "Visit " + (i + 1)).join(
      "\n",
    );
    for (const box of await lists.all()) await box.fill(lines + "\n");
    await lists.first().fill(lines + "\nExtra");
    await click(b, "Save");
    await b.getByText(/Three Words accepts up to 50/).waitFor();
    assert.equal(await lists.first().inputValue(), lines + "\nExtra");
    await lists.first().fill(lines + "\n");
    await save(b);
    await reload(b);
    await click(b, "Resume Deep Think");
    for (const box of await lists.all())
      assert.equal(await box.inputValue(), lines);
    await capture(b, "fifty-items", lists.first());
    const prose = b.locator(
      'section[id^="q-"] textarea:not(.ratingLine textarea):not([placeholder="One thought per line"])',
    );
    assert.ok((await prose.count()) >= 10);
    for (const box of await prose.all()) await box.fill("Change");
    await save(b);
    for (const box of [
      ...(await prose.all()),
      ...(await lists.all()),
      field(b, "January"),
      await note(b),
    ])
      await box.fill("");
    await save(b);
    await reload(b);
    await click(b, "Resume Deep Think");
    for (const box of [
      ...(await prose.all()),
      ...(await lists.all()),
      field(b, "January"),
      await note(b),
    ])
      assert.equal(await box.inputValue(), "");
    assert.equal(await workNote.inputValue(), "First full year.");
    console.log(
      width,
      "annual notes, text and list clearing, eight 50-item lists plus final newline, import and date targets passed",
    );

    // Preserve the original action through the version prompt, including
    // completion and navigation. A competing answer in a successor requires
    // a second, field-specific choice before either answer can change.
    for (const [year, action, keep] of [
      [2025, "Save", false],
      [2024, "Finish", true],
      [2023, "Plan", false],
      [2022, "Save", false],
    ]) {
      const mode = action === "Finish" ? "ok" : "quick";
      const source = await post("reflections", {
        year,
        mode,
        period: "year_end",
      });
      const original = "Coastal trail " + year;
      await post("save", { id: source.id, answers: { commitment: original } });
      await both(reload);
      await click(a, "Timeline");
      const fromYear = (p) =>
        p.locator(".year").filter({ has: text(p, String(year)) });
      await fromYear(a).locator(".entry").click();
      await click(b, "Search");
      await b.getByPlaceholder("Search answers").fill(original);
      await click(b, "Find");
      await b.locator(".searchHit").click();
      const commitment = field(b, "Your Commitment");
      const edit = original + " with Nina.";
      await commitment.fill(edit);
      await (await note(b, year)).fill("Keep this shared note.");
      await click(a, mode === "quick" ? "Upgrade to ok" : "Upgrade to deep");
      await text(
        a,
        (mode === "quick" ? "Just Ok" : "Deep Think") + " · Current version",
      ).waitFor();
      const overlap = year === 2022;
      if (overlap) {
        await field(a, "Your Commitment").fill("Walk to the lake.");
        await save(a);
      }
      const journalBefore = await get("journal"),
        reviewsBefore = await get("review-data");
      const current = journalBefore.reflections.find(
        (r) => r.year === year && r.is_current,
      );
      assert.notEqual(current.id, source.id);
      if (action === "Plan") b.once("dialog", (d) => d.accept());
      await click(b, action);
      const dialog = b.getByRole("dialog");
      await dialog.waitFor();
      assert.deepEqual(await get("journal"), journalBefore);
      assert.deepEqual(await get("review-data"), reviewsBefore);
      if (year === 2025) {
        await capture(b, "choose-version", dialog);
        await click(dialog, "Keep editing");
        await text(b, "Quick · Earlier version · 1").waitFor();
        assert.equal(await commitment.inputValue(), edit);
        await click(b, "Save");
        await dialog.waitFor();
      }
      await click(
        dialog,
        keep ? "Keep in earlier version" : "Carry into current version",
      );
      if (overlap) {
        await panel.waitFor();
        assert.deepEqual(await get("journal"), journalBefore);
        assert.deepEqual(await get("review-data"), reviewsBefore);
        assert.ok((await panel.innerText()).includes("Walk to the lake."));
        assert.equal(await commitment.inputValue(), edit);
        await click(panel, "Keep my edit");
        await click(b, "Save");
      }
      if (action === "Plan") await button(b, "Edit purpose").waitFor();
      else await text(b, "Saved").waitFor();
      const after = await get("journal");
      const changed = keep ? source.id : current.id,
        untouched = keep ? current.id : source.id;
      const answer = (id) =>
        after.responses.find(
          (r) => r.reflection_id === id && r.question_id === "commitment",
        ).value;
      assert.equal(answer(changed), edit);
      assert.equal(answer(untouched), original);
      assert.equal(
        after.reflections.find((r) => r.id === changed).completed,
        action === "Finish",
      );
      assert.equal(
        after.reflections.find((r) => r.id === untouched).completed,
        false,
      );
      assert.equal(
        (await get("review-data")).contexts.find((r) => r.year === year)
          .context,
        "Keep this shared note.",
      );
      console.log(
        width,
        action,
        year,
        "version choice, no premature writes and target verified",
      );
    }
    assert.deepEqual(
      conflicts.slice(4 + editors.length),
      Array(6).fill("/api/save"),
    );
    assert.deepEqual(errors, []);
    console.log(
      width,
      theme,
      "two-tab resume, all three journal save paths, shared note, list, word, mandate, refresh and evidence passed",
    );
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}
