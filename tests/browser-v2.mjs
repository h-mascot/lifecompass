import { verifyFailure } from "./coach-off.mjs";
import { fakeCoach } from "./fake-coach.mjs";
import { verifyDrafts } from "./browser-drafts.mjs";
import { chromium } from "playwright";
import { randomUUID } from "node:crypto";
import { strict as assert } from "node:assert";
import { join } from "node:path";

const stopModel = await fakeCoach();
const browser = await chromium.launch();
const shots = process.env.COMPASS_SHOTS;
const base = process.env.BASE_URL;
try {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 390 ? 844 : 860 },
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    // A fixed browser calendar keeps the seven logged days inside one quarter.
    await page.clock.setFixedTime(new Date("2026-12-29T12:00:00"));
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.exposeFunction("cspProblem", (s) => errors.push(s));
    await page.addInitScript(() =>
      document.addEventListener("securitypolicyviolation", (e) =>
        window.cspProblem(e.violatedDirective),
      ),
    );
    const button = (name) => page.getByRole("button", { name, exact: true });
    const click = (name) => button(name).click();
    const field = (name) => page.getByLabel(name, { exact: true });
    const text = (s) => page.getByText(s, { exact: true });
    const dailyStatus = page.locator(".daily [role=status]");
    async function checkPeriods() {
      for (const value of ["q1", "mid_year", "year_end"]) {
        await field("Period").selectOption(value);
        const fits = await field("Period").evaluate((select) => {
          const style = getComputedStyle(select);
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.font =
            style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
          const label = select.selectedOptions[0].textContent;
          const width =
            select.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight) -
            20;
          return ctx.measureText(label).width <= width;
        });
        assert.ok(fits, value + " needs space for the label and arrow");
      }
    }
    async function screen(view, all = true) {
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => scrollTo(0, 0));
      const measure = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        stripes: Array.from(
          document.querySelectorAll(".entry,.panel,.suggestion,.leaf"),
        ).filter((x) => parseFloat(getComputedStyle(x).borderLeftWidth) > 1)
          .length,
        dash: /[–—]/.test(document.body.innerText),
      }));
      assert.deepEqual(measure, { overflow: 0, stripes: 0, dash: false }, view);
      assert.deepEqual(errors, [], view);
      if (!shots) return;
      const snap = async (suffix) =>
        page.screenshot({
          path: join(shots, "after-" + width + "-" + view + suffix + ".png"),
          fullPage: all,
        });
      await snap("");
      await click("Use dark mode");
      await snap("-dark");
      await click("Use light mode");
    }
    async function saved(label) {
      const pending = page.waitForResponse(
        (r) => r.url().endsWith("/api/plan") && r.request().method() === "POST",
      );
      await click(label);
      const response = await pending;
      assert.equal(response.status(), 200, await response.text());
      await page
        .getByRole("status")
        .filter({ hasText: /\b[Ss]aved|linked|Accepted|Dismissed|complete/ })
        .first()
        .waitFor();
    }
    const reviewStatus = page.locator("form [role=status]");
    async function checkReviewDraft(kind, original, replacement, otherPeriod) {
      const next = page.locator("textarea[name=next]");
      const reflection = page.locator("textarea[name=reflection]");
      const savedText = await reflection.inputValue();
      const actionTop = () =>
        button("Update " + kind + " review").evaluate(
          (el) => el.getBoundingClientRect().top + scrollY,
        );
      assert.equal(await reviewStatus.innerText(), "Saved to history");
      const savedTop = await actionTop();
      await reflection.fill(savedText + " Another thought.");
      assert.equal(await reviewStatus.innerText(), "Unsaved changes");
      assert.equal(await actionTop(), savedTop, "Update button moved on edit");
      await reflection.fill(savedText);
      assert.equal(await reviewStatus.innerText(), "Saved · editable");
      await next.fill(replacement);
      assert.equal(await reviewStatus.innerText(), "Unsaved changes");
      assert.equal(await page.getByText(/saved to history/i).count(), 0);
      const warning = page.waitForEvent("dialog");
      const navigate = click(otherPeriod);
      await (await warning).dismiss();
      await navigate;
      assert.equal(await next.inputValue(), replacement);
      assert.equal(await reviewStatus.innerText(), "Unsaved changes");
      await next.fill(original);
      assert.equal(await reviewStatus.innerText(), "Saved · editable");
      await next.fill("  " + replacement + "  ");
      await saved("Update " + kind + " review");
      assert.equal(await next.inputValue(), replacement);
      assert.equal(await reviewStatus.innerText(), "Saved to history");
    }
    async function findVersions() {
      await click("Search");
      await field("Year").selectOption("2025");
      await page.getByPlaceholder("Search answers").fill("coastal trail");
      await click("Find");
      await page.locator(".entry").nth(1).waitFor();
      assert.equal(await page.locator(".entry").count(), 2);
    }
    async function openVersion(version, answer) {
      const hit = page.getByRole("button", {
        name: new RegExp(
          "2025 · Year-End Reflection.*" +
            version +
            ".*Biggest Accomplishments",
        ),
      });
      await hit.click();
      const identity = page.locator("#editing-version");
      assert.match(
        await identity.innerText(),
        new RegExp("2025 · Year-End Reflection\\s*" + version),
      );
      const box = await identity.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= page.viewportSize().height);
      assert.equal(await field("Biggest Accomplishments").inputValue(), answer);
    }
    try {
      await page.goto(base + "/auth", { waitUntil: "networkidle" });
      await screen("auth", false);
      await click("Create account");
      await field("Email").fill(
        width === 1280 ? "model6@example.test" : "model7@example.test",
      );
      await field("Password").fill(randomUUID());
      await click("Sign up");
      await button("Start reflection").waitFor();
      await screen("empty", false);
      await checkPeriods();
      await click("Insights");
      await screen("empty-insights");
      await button("Start reflection").waitFor();
      await checkPeriods();
      await click("Import journal");
      await field("Journal file").waitFor();
      await click("Settings");
      const scope = field("Read assessments and agent performance");
      const offset = await scope.evaluate((box) => {
        const line = box
          .closest("label")
          .querySelector("span")
          .getBoundingClientRect();
        const check = box.getBoundingClientRect();
        return Math.abs(line.y - check.y);
      });
      assert.ok(offset < 8, "Permission box stays beside its first line");
      await text("Read assessments and agent performance").click();
      assert.ok(await scope.isChecked());
      await scope.uncheck();
      await click("Print");
      assert.equal(await button("Print / Save PDF").count(), 0);
      await screen("empty-print");
      await click("Start a reflection");
      await checkPeriods();
      await click("Print");
      await click("Import journal");
      await field("Journal file").waitFor();
      for (const tab of ["Plan", "Reviews", "History", "Coach"]) {
        await click(tab);
        await screen("empty-" + tab.toLowerCase());
      }
      await text("Model coaching is off").waitFor();
      const dream = "Publish a collection of field essays",
        purpose = "Make time to write about the places we share.";
      await click("Import");
      await page.locator("input[type=file]").setInputFiles({
        name: "old.json",
        mimeType: "application/json",
        buffer: Buffer.from(
          JSON.stringify({
            reflections: [2024, 2025, 2026].map((year, i) => ({
              id: "past" + year,
              year,
              period: "year_end",
              mode: "quick",
              completed: year !== 2025,
              responses: {
                ...(year === 2025
                  ? { three_words: ["Home", "Salt", "Air"] }
                  : {}),
                dreams: [dream, "Take the kids hiking every month"],
                word_of_year: ["Listen", "Root", "Attention"][i],
                commitment: purpose,
                accomplishments: ["Spent six Sundays on the coastal trail"],
              },
            })),
          }),
        ),
      });
      await click("Import file");
      await page.getByText(/conflicts merged/).waitFor();
      await page.reload({ waitUntil: "networkidle" });
      await click("Timeline");
      const imported = page
        .locator(".entry")
        .filter({ hasText: "5 of 8 answered" });
      await imported.click();
      await text("5 of 8 answered").waitFor();
      await screen("imported-review", false);
      await click("Save");
      await text("Saved").waitFor();
      await text("5 of 8 answered").waitFor();
      await field("Gratitude").fill("Kind readers");
      await text("6 of 8 answered").waitFor();
      await text("Unsaved changes").waitFor();
      await field("Gratitude").fill("");
      await text("5 of 8 answered").waitFor();
      await click("Timeline");
      await imported.waitFor();
      await click("Today");
      await click("Plan from my answers");
      await screen("onboarding");
      await click("Use this commitment");
      assert.equal(
        await page.locator("textarea[name=purpose]").inputValue(),
        purpose,
      );
      await saved("Save purpose");
      await page
        .getByRole("button", { name: new RegExp(dream) })
        .first()
        .click();
      assert.equal(await field("Aim").inputValue(), dream);
      await page
        .getByRole("combobox", { name: "Life area" })
        .selectOption("craft");
      await field("Why does this matter?").fill(
        "Keep the stories of our coastline alive.",
      );
      await saved("Save aim");
      await click("Add yearly goal");
      const yr = "Finish the first manuscript";
      await field("Yearly goal title").fill(yr);
      await page
        .locator("input[name=measure]")
        .fill("Twelve essays ready for editing");
      await saved("Save goal");
      await click("Add quarterly goal");
      const q = "Draft three coastal essays";
      await field("Quarterly goal title").fill(q);
      await page
        .getByRole("combobox", { name: "Sessions per week" })
        .selectOption("3");
      await page.locator("input[name=measure]").fill("Three complete drafts");
      await saved("Save goal");
      await click("Today");
      const start = Date.now();
      const did = "Wrote the opening page about the lighthouse.";
      await page
        .getByRole("textbox", { name: "What did you do?" })
        .pressSequentially(did, { delay: 85 });
      await page.getByRole("checkbox", { name: q }).check();
      await page
        .locator("input[name=note]")
        .fill("A late call cut my writing time in half.");
      assert.equal(await dailyStatus.innerText(), "Unsaved changes");
      await saved("Save review");
      const elapsed = Date.now() - start;
      assert.ok(elapsed < 120000);
      await click("Reviews");
      await page.getByText(/^1 day logged/).waitFor();
      assert.equal(await page.getByText(/1 linked day/).count(), 2);
      await text(did).waitFor();
      await page
        .locator("textarea[name=reflection]")
        .fill("A quiet morning made the first page possible.");
      const next = "Keep Tuesdays free until ten.";
      await page.locator("textarea[name=next]").fill(next);
      assert.equal(await reviewStatus.innerText(), "Unsaved changes");
      await saved("Save quarterly review");
      const revised = "Keep Saturday free until ten.";
      await checkReviewDraft("quarterly", next, revised, "Year");
      await page.locator("textarea[name=next]").fill(next);
      await saved("Update quarterly review");
      await click("Year");
      assert.equal(await page.getByText(/saved to history/i).count(), 0);
      assert.equal(await reviewStatus.innerText(), "");
      await text(next).waitFor();
      await text(did).waitFor();
      await page
        .locator("textarea[name=reflection]")
        .fill("My notes became a working draft.");
      const commitment = "Share the first draft with two local readers.";
      await page.locator("textarea[name=next]").fill(commitment);
      await saved("Save yearly review");
      await checkReviewDraft(
        "yearly",
        commitment,
        "Read the draft to Ari.",
        "Q1",
      );
      await screen("year");
      await field("Review year").selectOption("2025");
      assert.equal(await page.getByText(/saved to history/i).count(), 0);
      assert.equal(await reviewStatus.innerText(), "");
      await field("Review year").selectOption("2026");
      assert.equal(
        await page.locator("textarea[name=next]").inputValue(),
        "Read the draft to Ari.",
      );
      await click("Q4");
      await click("Today");
      for (const [i, line] of [
        "Wrapped up client invoices.",
        "Made dinner for six.",
        "Walked the coast with the kids.",
        "Took a train to see my parents.",
        "Caught up on calls.",
        "Read through the holiday post.",
      ].entries()) {
        await page.locator(".week button").nth(i).click();
        assert.equal(await dailyStatus.innerText(), "About a minute");
        assert.equal(await page.getByText(/Review saved/).count(), 0);
        await page
          .getByRole("textbox", { name: "What did you do?" })
          .fill(line);
        await saved("Save review");
      }
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(
        await page
          .getByRole("textbox", { name: "What did you do?" })
          .inputValue(),
        did,
      );
      assert.ok(await page.getByRole("checkbox", { name: q }).isChecked());
      await text("7 of 7 days logged").waitFor();
      await screen("today");
      await click("Plan");
      assert.equal(await page.getByText(/1 day linked$/).count(), 2);
      await screen("plan");
      await click("Reviews");
      assert.equal(
        await page.locator("textarea[name=next]").inputValue(),
        next,
      );
      await screen("quarter");
      await click("Coach");
      await text("No coaching records yet").waitFor();
      assert.equal(await button("Ask the model").count(), 0);
      assert.equal(await button("Check alignment").count(), 0);
      await click("Allow model coaching");
      await button("Ask the model").waitFor();
      await verifyFailure(context);
      await click("Ask the model");
      await text("Where you drifted").waitFor();
      await page
        .locator(".suggestion")
        .getByText(/You wrote .*late call/)
        .waitFor();
      await page.locator("summary").first().click();
      await page
        .locator("details[open]")
        .getByText(/Wrapped up client invoices/)
        .waitFor();
      await page.locator("summary").first().click();
      await page
        .locator("textarea[name=proposal]")
        .fill("Draft three coastal essays on Tuesday mornings");
      await click("Check alignment");
      await page.getByText(/^aligned ·/i).waitFor();
      await screen("coach");
      await saved("Accept");
      await click("Today");
      await saved("Mark done");
      await click("History");
      await screen("history");
      await click("Checks");
      await page
        .locator(".entry strong")
        .filter({ hasText: /Draft three coastal essays on Tuesday/ })
        .waitFor();
      await page.locator("summary").click();
      await page
        .locator("details[open]")
        .getByText(/2026-Q4/)
        .waitFor();
      await click("Days");
      await page.getByText(did).click();
      assert.equal(await dailyStatus.innerText(), "Saved · editable");
      const note = page.locator("input[name=note]");
      const previous = await note.inputValue();
      await note.fill("");
      assert.equal(await dailyStatus.innerText(), "Unsaved changes");
      await note.fill(previous);
      assert.equal(await dailyStatus.innerText(), "Saved · editable");
      const tag = page.getByRole("checkbox", { name: q });
      await tag.uncheck();
      assert.equal(await dailyStatus.innerText(), "Unsaved changes");
      await tag.check();
      assert.equal(await dailyStatus.innerText(), "Saved · editable");
      assert.equal(
        await page
          .getByRole("textbox", { name: "What did you do?" })
          .inputValue(),
        did,
      );
      await page
        .getByRole("textbox", { name: "What did you do?" })
        .fill("Wrote and revised the first page.");
      assert.equal(await dailyStatus.innerText(), "Unsaved changes");
      await screen("draft");
      const warning = page.waitForEvent("dialog");
      const navigate = click("Reviews");
      await (await warning).dismiss();
      await navigate;
      assert.equal(
        await page.locator("textarea[name=did]").inputValue(),
        "Wrote and revised the first page.",
      );
      await note.fill("  " + previous + "  ");
      await saved("Update review");
      assert.equal(await note.inputValue(), previous);
      assert.equal(await dailyStatus.innerText(), "Review saved");
      await click("Today");
      for (let i = 1; i <= 2; i++) {
        await page.locator(".week button").nth(i).click();
        await page.getByRole("checkbox", { name: q }).check();
        await saved("Update review");
      }
      await click("Coach");
      await click("Ask the model");
      await saved("Dismiss");
      await click("History");
      await click("Actions");
      await page.getByText(/dismissed/i).waitFor();
      await click("Timeline");
      await screen("timeline");
      await page.locator(".entry").first().click();
      await field("Dreams & Wishes").waitFor();
      await screen("review", false);
      await click("Insights");
      await screen("insights");
      await click("Search");
      await screen("search");
      await page.getByPlaceholder("Search answers").fill("revised");
      await click("Find");
      await button("View daily history").waitFor();
      await screen("search-empty");
      await click("View daily history");
      assert.equal(await button("Days").getAttribute("aria-pressed"), "true");
      await text("Wrote and revised the first page.").waitFor();
      await click("Import");
      await screen("import");
      await click("Print");
      await screen("print", false);
      await click("Timeline");
      await imported.click();
      await click("Upgrade to ok");
      await button("Upgrade to deep").waitFor();
      const original = "Spent six Sundays on the coastal trail";
      const updated = original + " with Maya";
      await findVersions();
      await screen("versions");
      await openVersion("Quick · Earlier version", original);
      await field("Biggest Accomplishments").fill(updated);
      await click("Save");
      await text("Saved").waitFor();
      await page.reload({ waitUntil: "networkidle" });
      await findVersions();
      await openVersion("Just Ok · Current version", original);
      await findVersions();
      await openVersion("Quick · Earlier version", updated);
      await verifyDrafts(page, width);
      await click("Today");
      await page.locator("[name=did]").fill("An unfinished day");
      const prompts = [];
      const confirmLogout = async (dialog) => {
        prompts.push(dialog.type());
        await dialog.accept();
      };
      page.on("dialog", confirmLogout);
      await click("Sign out");
      await button("Sign in").waitFor();
      page.off("dialog", confirmLogout);
      assert.deepEqual(prompts, ["confirm"]);
      assert.deepEqual(errors, []);
      console.log(
        width +
          "px v2 passed. Automated daily entry " +
          elapsed +
          " ms. No CSP errors, overflow, side stripes or long dashes.",
      );
    } catch (e) {
      console.error(
        width,
        errors,
        (await page.locator("body").innerText()).slice(0, 900),
      );
      throw e;
    } finally {
      await context.close();
    }
  }
} finally {
  stopModel();
  await browser.close();
}
