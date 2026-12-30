import { verifyOffScreen } from "./coach-off.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { post } from "./mcp-client.mjs";
const browser = await chromium.launch();
try {
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(8000);
    const errors = [];
    await page.exposeFunction("reportViolation", (directive) =>
      errors.push("CSP " + directive),
    );
    await page.addInitScript(() =>
      document.addEventListener("securitypolicyviolation", (e) =>
        window.reportViolation(e.violatedDirective),
      ),
    );
    page.on("pageerror", (err) => errors.push(String(err)));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("response", (r) => {
      if (r.status() >= 500) errors.push(r.url());
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const click = (name) => button(name).click();
    const field = (name) => page.getByLabel(name, { exact: true });
    async function check(stage) {
      await page.waitForTimeout(350);
      const issues = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        stripes: Array.from(document.querySelectorAll("body *"))
          .filter((e) => parseFloat(getComputedStyle(e).borderLeftWidth) >= 2)
          .map((e) => e.tagName),
      }));
      assert.deepEqual(issues, { overflow: 0, stripes: [] }, stage);
      assert.deepEqual(errors, []);
      if (["recall", "report", "timeline"].includes(stage))
        await page.screenshot({
          path: "/tmp/lifecompass-" + width + "-" + stage + ".png",
          fullPage: stage === "report",
        });
    }
    async function create(year) {
      await field("Year").fill(String(year));
      await click("Start reflection");
      await field("Dreams & Wishes").waitFor();
      for (const select of await page
        .locator("#q-life_areas_past select")
        .all())
        await select.selectOption(year === 2025 ? "6" : "8");
    }
    const email = randomUUID() + "@example.test",
      password = randomUUID();
    try {
      await page.goto(process.env.BASE_URL + "/auth", {
        waitUntil: "networkidle",
      });
      await check("auth");
      await click("Create account");
      for (const action of ["Sign up", "Sign in"]) {
        await field("Email").fill(email);
        await field("Password").fill(password);
        await click(action);
        await button("Start reflection").waitFor();
        if (action === "Sign up") {
          await click("Sign out");
          await button("Sign in").waitFor();
        }
      }
      await verifyOffScreen(page);
      await create(2025);
      await field("Dreams & Wishes").fill("Run a marathon");
      await field("Word of the Year").fill("Momentum");
      await field("Three Words").fill("Calm\nStrong\nReady");
      for (const accept of [false, true]) {
        const prompt = page.waitForEvent("dialog");
        const upgrade = click("Upgrade to ok");
        const question = await prompt;
        assert.match(question.message(), /upgraded reflection/);
        if (accept) await question.accept();
        else await question.dismiss();
        await upgrade;
        if (!accept)
          assert.equal(
            await field("Word of the Year").inputValue(),
            "Momentum",
          );
      }
      await button("Upgrade to deep").waitFor();
      assert.equal(await field("Word of the Year").inputValue(), "Momentum");
      await click("Upgrade to deep");
      await field("Best Moments").waitFor();
      assert.equal(
        await field("Dreams & Wishes").inputValue(),
        "Run a marathon",
      );
      await click("Finish");
      await page.getByText("Saved", { exact: true }).waitFor();
      await click("Timeline");
      await create(2026);
      await page.evaluate(() => scrollTo(0, 0));
      const recall = page.locator("#q-three_words > details");
      for (const word of ["Strong", "Momentum", "Run a marathon"])
        assert.ok((await recall.innerText()).includes(word));
      const panel = await recall.boundingBox(),
        input = await field("Three Words").boundingBox();
      assert.ok(
        width === 390 ? panel.y > input.y : panel.x > input.x + input.width,
      );
      await check("recall");
      await field("Biggest Accomplishments").fill("Ran a marathon");
      await field("Word of the Year").fill("Stillness");
      await click("Save");
      await page.getByText("Saved", { exact: true }).waitFor();
      await click("Insights");
      await page.getByText("100%", { exact: true }).waitFor();
      const radar = page.getByRole("img", { name: "Life balance radar" });
      assert.equal(await radar.locator("g polygon").count(), 2);
      await click("Compare 2025");
      assert.equal(await radar.locator("g polygon").count(), 1);
      await click("Compare 2025");
      await check("report");
      await click("Search");
      await page.getByPlaceholder("Search answers").fill("marathon");
      await field("Year").selectOption("2026");
      await field("Period").selectOption("year_end");
      await field("Mode").selectOption("quick");
      await click("Find");
      await page.locator("mark").waitFor();
      await check("search");
      await page.locator("mark").click();
      assert.equal(
        await field("Biggest Accomplishments").inputValue(),
        "Ran a marathon",
      );
      await field("Gratitude").fill("Saved on navigation");
      for (const accept of [false, true]) {
        const pending = page.waitForEvent("dialog");
        const leave = click("Print");
        const dialog = await pending;
        assert.match(dialog.message(), /Save your changes/);
        if (accept) await dialog.accept();
        else await dialog.dismiss();
        await leave;
        if (!accept)
          assert.equal(
            await field("Gratitude").inputValue(),
            "Saved on navigation",
          );
      }
      await page.getByText("Saved on navigation", { exact: true }).waitFor();
      await check("print");
      assert.ok((await page.pdf()).length > 1000);
      await click("Timeline");
      await check("timeline");
      async function download(kind) {
        const pending = page.waitForEvent("download");
        await page.getByText("Export " + kind, { exact: true }).click();
        return readFile(await (await pending).path(), "utf8");
      }
      const archive = await download("JSON");
      assert.match(
        await download("Markdown"),
        /2025[\s\S]*Momentum[\s\S]*2026[\s\S]*Stillness/,
      );
      await click("Import");
      await page.locator("input[type=file]").setInputFiles({
        name: "journal.json",
        mimeType: "application/json",
        buffer: Buffer.from(archive),
      });
      await click("Import file");
      await page.getByText(/conflicts merged/).waitFor();
      await check("import");
      await click("Timeline");
      assert.deepEqual(JSON.parse(await download("JSON")), JSON.parse(archive));
      await check("restored");
      await click("Settings");
      await field("Agent name").fill("Walking coach");
      await field("Expires after").selectOption("7");
      await field("Read and export reviews").check();
      await click("Create token");
      const token = await field("New token").inputValue();
      assert.ok(/^lc_[a-f0-9]{64}$/.test(token));
      await check("one-time display");
      await click("Done");
      await click("Timeline");
      await click("Settings");
      await button("Revoke").waitFor();
      assert.equal(await field("New token").count(), 0);
      assert.ok(!(await page.content()).includes(token));
      const list = () =>
        post(
          token,
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "list_reviews" },
          }),
        );
      const result = await (await list()).json();
      assert.ok(
        result.result.structuredContent.reviews.some((r) => r.year === 2026),
      );
      await click("Refresh");
      await page.getByText(/list_reviews/).waitFor();
      await check("agent settings");
      if (process.env.MCP_EVIDENCE_DIR)
        await page.screenshot({
          path: process.env.MCP_EVIDENCE_DIR + "/settings-" + width + ".png",
          fullPage: true,
        });
      await click("Revoke");
      await page.getByText("Token revoked").waitFor();
      assert.equal((await list()).status, 401);
      await check("revoked");
      console.log(
        width,
        height,
        "passed; 0 console, page, CSP errors, 5xx, overflow or stripes",
      );
    } catch (err) {
      console.error(
        errors,
        (await page.locator("body").innerText()).slice(0, 450),
      );
      throw err;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
