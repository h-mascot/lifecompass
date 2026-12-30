import { findings } from "./fake-coach.mjs";
import { verifyConflicts } from "./browser-conflicts.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { client, signup, issue } from "./mcp-client.mjs";
const base = process.env.BASE_URL,
  shots = process.env.COMPASS_SHOTS;
const browser = await chromium.launch();
const packets = [];
const checks = [];
const contextLeaks = [];
const model = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const packet = JSON.parse(JSON.parse(body).messages[1].content);
  contextLeaks.push(body.includes("A note about the ridge."));
  if (!packet.proposals) packets.push(body);
  else checks.push(packet.proposals.length);
  res.end(
    JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify(
              packet.proposals
                ? findings(packet)
                : {
                    answer: 8,
                    reasoning: "Three uninterrupted months of practice.",
                    sources: ["performance"],
                  },
            ),
          },
        },
      ],
    }),
  );
});
try {
  const endpoint = new URL(process.env.COACH_BASE_URL);
  assert.equal(endpoint.hostname, "127.0.0.1");
  model.listen(Number(endpoint.port), "127.0.0.1");
  await once(model, "listening");
  for (const width of [1280, 390]) {
    const height = width === 390 ? 844 : 860;
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.clock.setFixedTime(new Date("2026-12-29T12:00:00Z"));
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("request", (r) => {
      if (!r.url().startsWith(base + "/")) errors.push("external request");
    });
    const user = await signup(
      width === 1280 ? "model8@example.test" : "model9@example.test",
    );
    const [name, value] = user.cookie.split("=");
    await page
      .context()
      .addCookies([{ name, value, url: base, httpOnly: true, secure: true }]);
    const assessor = client(await issue(user, ["assessment:submit"], "Scout"));
    const helper = client(
      await issue(
        user,
        ["reviews:read", "coaching:append", "context:write"],
        "Willow",
      ),
    );
    const field = (name) => page.getByLabel(name, { exact: true });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const click = (name) => button(name).click();
    const text = (name) => page.getByText(name, { exact: true });
    async function snap(label, anchor) {
      await page.evaluate(() => document.fonts.ready);
      if (anchor)
        await anchor.evaluate((el) =>
          window.scrollTo(
            0,
            window.scrollY + el.getBoundingClientRect().top - 20,
          ),
        );
      else await page.evaluate(() => scrollTo(0, 0));
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
        0,
        label,
      );
      assert.deepEqual(errors, [], label);
      if (!shots) return;
      for (const theme of ["light", "dark"]) {
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);
        await page.screenshot({
          path: join(
            shots,
            "after-" +
              width +
              "-" +
              label +
              (theme === "dark" ? "-dark" : "") +
              ".png",
          ),
        });
      }
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "light";
      });
    }
    try {
      await page.goto(base + "/dashboard", { waitUntil: "networkidle" });
      await click("Settings");
      assert.equal(await page.locator('input[name="scope"]').count(), 18);
      assert.equal(await field("Evidence year").inputValue(), "2026");
      await click("Enable Company performance");
      await field("Evidence for Company performance in 2026").fill(
        "Practice logs show three full months of weekly sessions.",
      );
      await click("Save evidence");
      await text("Company performance evidence saved for 2026").waitFor();
      await snap(
        "sources",
        page.getByRole("heading", { name: "Evidence sources" }),
      );
      await click("Coach");
      await click("Allow model coaching");
      await button("Turn off model coaching").waitFor();
      await click("Timeline");
      await field("Year").fill("2026");
      await click("Start reflection");
      const list = Array.from(
        { length: 20 },
        (_, i) => "Trail walk " + (i + 1),
      ).join("\n");
      await field("Biggest Accomplishments").fill(list);
      await field("Health & Fitness").selectOption("9");
      const health = page
        .locator(".ratingLine")
        .filter({ has: field("Health & Fitness") });
      await health.locator("summary").first().click();
      await field("Health & Fitness context").fill(
        "My Wednesday walks became a habit.",
      );
      await field("Gratitude").fill("The view from the ridge.");
      await page.locator("#q-gratitude fieldset summary").click();
      await field("Gratitude context").fill("A note about the ridge.");
      await click("Save");
      await text("Saved").waitFor();
      await snap("answer-context", page.locator("#q-gratitude"));
      const {
        reviews: [{ id: review_id }],
      } = await helper.ok("list_reviews");
      const target = { year: 2026, review_id };
      const brief = await assessor.ok("assessment_brief", target);
      assert.deepEqual(brief.sources, ["performance"]);
      await assessor.denied("get_review", { review_id }, /Assessor/);
      const citations = [
        {
          source: "performance",
          reference: "October log",
          excerpt: "Eight of twelve walks completed.",
        },
      ];
      const rating = {
        ...target,
        question_id: "life_areas_past",
        area_id: "health_fitness",
        answer: 7,
        reasoning: "Eight walks completed. The last four were postponed.",
        citations,
      };
      await assessor.ok("submit_assessment", rating);
      await assessor.ok("submit_assessment", {
        ...rating,
        area_id: "relationships",
        citations: [],
      });
      await assessor.ok("submit_assessment", {
        year: 2026,
        agent_name: "Willow",
        question_id: "reliability",
        answer: 8,
        reasoning: "Followed up on eight planned sessions.",
        citations,
      });
      await helper.ok("append_coaching_record", {
        kind: "commitment",
        occurred_on: "2026-12-22",
        title: "Keep Wednesday free",
        body: "Block the first hour for a walk on the ridge.",
        source: "December conversation",
      });
      await helper.ok("import_rating_context", {
        year: 2026,
        data: { work_career: "A shorter work week helped." },
      });
      await page.reload({ waitUntil: "networkidle" });
      await click("Timeline");
      await page.locator("button.entry").first().click();
      assert.equal(await field("Biggest Accomplishments").inputValue(), list);
      await field("Biggest Accomplishments").evaluate(
        (el) => (el.scrollTop = el.scrollHeight),
      );
      await snap("long-list", page.locator("#q-accomplishments"));
      await click("Agent mode");
      assert.equal(await field("Health & Fitness").inputValue(), "9");
      await health.getByText("View context").click();
      assert.equal(
        await field("Health & Fitness context").inputValue(),
        "My Wednesday walks became a habit.",
      );
      assert.equal(
        await field("Work & Career context").inputValue(),
        "A shorter work week helped.",
      );
      assert.equal(
        await field("Gratitude context").inputValue(),
        "A note about the ridge.",
      );
      await health.getByText(/October log/).click();
      await text("-2 vs you").waitFor();
      await text("Missing evidence. No score.").waitFor();
      await snap("assessment", health);
      const relationships = page
        .locator(".ratingLine")
        .filter({ has: field("Relationships") });
      await snap("gap", relationships);
      await health.getByText("Assess with coach").click();
      await text("Three uninterrupted months of practice.").waitFor();
      assert.doesNotMatch(
        packets.at(-1),
        /Wednesday walks|view from the ridge|shorter work week|A note about the ridge\./,
      );
      await snap("built-in", health);
      await click("Reviews");
      await click("Year");
      await page.locator("button.entry").filter({ hasText: "Willow" }).click();
      await field("Delivery").fill(
        "Planned eight walks and sent useful reminders.",
      );
      await field("Reliability").selectOption("9");
      await click("Save agent review");
      await text("Agent review saved").waitFor();
      await page.getByText(/Reliability · You 9 · Assessor 8/).waitFor();
      await snap(
        "performance",
        page.getByRole("heading", { name: "How did your agents perform?" }),
      );
      await snap("performance-detail", field("Reliability").locator(".."));
      await click("Coach");
      await text("Keep Wednesday free").waitFor();
      await snap(
        "coaching",
        page.getByRole("heading", { name: "Coaching records" }),
      );
      await click("Settings");
      await click("Disable Company performance");
      await button("Enable Company performance").waitFor();
      await snap(
        "withdrawn",
        page.getByRole("heading", { name: "Evidence sources" }),
      );
      await assessor.denied(
        "submit_assessment",
        { ...rating, area_id: "personal_growth" },
        /disabled/,
      );
      assert.deepEqual(errors, []);
      // Continue in the same account, using a separate journal year.
      await verifyConflicts(context, width);
      console.log(
        width,
        "passed: 20 lines, context, cited blind comparison, gap, built-in, performance, author, revocation, zero overflow or errors",
      );
    } catch (e) {
      console.error(
        width,
        errors,
        (await page.locator("body").innerText()).slice(0, 620),
      );
      throw e;
    } finally {
      await context.close();
    }
  }
  assert.equal(packets.length, 2);
  assert.deepEqual(
    contextLeaks,
    contextLeaks.map(() => false),
  );
  assert.deepEqual(checks, [1, 1, 1, 1, 1, 1]);
} finally {
  model.close();
  await browser.close();
}
