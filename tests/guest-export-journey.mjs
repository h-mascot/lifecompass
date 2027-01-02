import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { openGuestEvidence } from "./guest-evidence.mjs";

const MODES = ["quick", "ok", "deep"];
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];
const baseUrl = process.env.LIFECOMPASS_GUEST_BASE_URL;
const artifactRoot =
  process.env.LIFECOMPASS_GUEST_ARTIFACT_DIR ??
  join(tmpdir(), "lifecompass-guest-export-artifacts");

function checkedLoopbackBaseUrl(value) {
  if (!value)
    throw new Error("LIFECOMPASS_GUEST_BASE_URL is required for app journeys");
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback =
    hostname === "localhost" ||
    hostname === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname);
  if (!loopback || !["http:", "https:"].includes(url.protocol))
    throw new Error("Guest export journeys require an HTTP loopback URL");
  return url;
}

async function assertGuestAvailableWithoutUpload(page) {
  assert.equal(
    new URL(page.url()).pathname,
    "/guest",
    "guest reflection should stay available without forced authentication",
  );
  for (const role of ["button", "link"]) {
    const actions = page.getByRole(role, {
      name: /\bupload\b/i,
    });
    for (let index = 0; index < (await actions.count()); index += 1)
      assert.equal(
        await actions.nth(index).isVisible(),
        false,
        "guest UI must not offer upload controls",
      );
  }
  assert.equal(
    await page.locator('input[type="file"]').count(),
    0,
    "guest UI must not expose file upload",
  );
}

async function waitForButtonEnabled(page, label, enabled = true) {
  await page.waitForFunction(
    ({ expectedLabel, expectedEnabled }) => {
      const button = [...document.querySelectorAll("button")].find((item) =>
        item.textContent?.includes(expectedLabel),
      );
      return button && !button.disabled === expectedEnabled;
    },
    { expectedLabel: label, expectedEnabled: enabled },
  );
}

async function enterReflection(page, mode, longAnswer, unrelatedAnswer) {
  await page.goto(`/guest?mode=${mode}`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await assertGuestAvailableWithoutUpload(page);

  let questionIndex = 0;
  while (
    !(await page
      .getByRole("button", { name: "Review answers", exact: true })
      .count())
  ) {
    const questionTitle = await page
      .getByRole("heading", { level: 1 })
      .innerText();
    if (questionIndex === 0) {
      const answer = page.getByRole("textbox").first();
      await answer.waitFor();
      await answer.fill(unrelatedAnswer);
    } else if (questionTitle === "Gratitude") {
      await page.getByRole("textbox").first().fill(longAnswer);
    }

    const action = questionIndex === 1 ? "Skip" : "Next";
    await page.getByRole("button", { name: action, exact: true }).click();
    questionIndex += 1;
  }

  await page
    .getByRole("button", { name: "Review answers", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Take a look back", exact: true })
    .waitFor();
  const review = await page.locator("body").innerText();
  assert.ok(
    review.includes(longAnswer),
    "review should retain the long synthetic answer",
  );
  assert.ok(
    review.includes(unrelatedAnswer),
    "review should retain the second synthetic answer",
  );
  await page
    .getByRole("button", { name: "Finish reflection", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Download my reflection (PDF)", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Create a share card (PNG)", exact: true })
    .waitFor();
  await assertGuestAvailableWithoutUpload(page);
}

async function comparePngPixels(page, previewBytes, downloadedBytes) {
  return page.evaluate(
    async ({ preview, downloaded }) => {
      const bitmap = async (base64) => {
        const binary = atob(base64);
        const bytes = Uint8Array.from(binary, (character) =>
          character.charCodeAt(0),
        );
        return createImageBitmap(new Blob([bytes], { type: "image/png" }));
      };
      const expected = await bitmap(preview);
      const actual = await bitmap(downloaded);
      if (expected.width !== actual.width || expected.height !== actual.height)
        return {
          width: actual.width,
          height: actual.height,
          pixelMismatches: -1,
        };

      const canvas = document.createElement("canvas");
      canvas.width = expected.width;
      canvas.height = expected.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context)
        throw new Error("PNG pixel comparison canvas is unavailable");
      context.drawImage(expected, 0, 0);
      const expectedPixels = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      ).data;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(actual, 0, 0);
      const actualPixels = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      ).data;
      let pixelMismatches = 0;
      for (let index = 0; index < expectedPixels.length; index += 4) {
        if (
          expectedPixels[index] !== actualPixels[index] ||
          expectedPixels[index + 1] !== actualPixels[index + 1] ||
          expectedPixels[index + 2] !== actualPixels[index + 2] ||
          expectedPixels[index + 3] !== actualPixels[index + 3]
        )
          pixelMismatches += 1;
      }
      return { width: canvas.width, height: canvas.height, pixelMismatches };
    },
    {
      preview: previewBytes.toString("base64"),
      downloaded: downloadedBytes.toString("base64"),
    },
  );
}

async function saveDownload(download, directory, name, extension) {
  const suggestedExtension = extname(
    download.suggestedFilename(),
  ).toLowerCase();
  assert.equal(suggestedExtension, extension);
  const destination = join(directory, `${name}${extension}`);
  await download.saveAs(destination);
  const file = await readFile(destination);
  assert.ok(
    (await stat(destination)).size > 100,
    "downloaded file should contain data",
  );
  return { destination, file };
}

async function assertPdfText(pdfPath, textPath, expectedTexts) {
  const result = spawnSync(
    "/usr/bin/python3",
    ["-m", "pymupdf", "gettext", pdfPath, "-output", textPath],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, "PDF text extraction should succeed");
  const extractedText = await readFile(textPath, "utf8");
  for (const expectedText of expectedTexts)
    assert.ok(
      extractedText.includes(expectedText),
      "downloaded PDF should preserve required reflection text",
    );
}

test("PNG pixel comparison detects equality and a changed pixel in Chromium", async (t) => {
  const browser = await chromium.launch({ headless: true });
  const { context, evidence } = await openGuestEvidence(browser);
  try {
    const page = await context.newPage();
    await page.setContent('<canvas width="2" height="1"></canvas>');
    const original = await page.locator("canvas").evaluate((canvas) => {
      const context = canvas.getContext("2d");
      context.fillStyle = "#24718b";
      context.fillRect(0, 0, 2, 1);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const changed = await page.locator("canvas").evaluate((canvas) => {
      const context = canvas.getContext("2d");
      context.fillStyle = "#24718b";
      context.fillRect(0, 0, 2, 1);
      context.fillStyle = "#ffffff";
      context.fillRect(1, 0, 1, 1);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const preview = Buffer.from(original, "base64");
    assert.deepEqual(await comparePngPixels(page, preview, preview), {
      width: 2,
      height: 1,
      pixelMismatches: 0,
    });
    assert.deepEqual(
      await comparePngPixels(page, preview, Buffer.from(changed, "base64")),
      {
        width: 2,
        height: 1,
        pixelMismatches: 1,
      },
    );
    await evidence.assertClean();
  } finally {
    evidence.dispose();
    await context.close();
    await browser.close();
  }
});

for (const mode of MODES) {
  test(
    `guest ${mode} exports at mobile and desktop sizes`,
    {
      skip: baseUrl
        ? false
        : "set LIFECOMPASS_GUEST_BASE_URL after the guest route is integrated",
    },
    async (t) => {
      const origin = checkedLoopbackBaseUrl(baseUrl);
      const browser = await chromium.launch({ headless: true });
      try {
        for (const viewport of VIEWPORTS) {
          await t.test(`${viewport.width}px viewport`, async (t) => {
            const longMarker = `SYNTHETIC_LONG_${mode}_${viewport.width}`;
            const unrelatedMarker = `SYNTHETIC_UNRELATED_${mode}_${viewport.width}`;
            const longAnswer = `${longMarker}\n\n${Array.from(
              { length: 12 },
              (_, index) =>
                `Paragraph ${index + 1}: a long local synthetic reflection with enough detail to exercise wrapping, export, and preview consistency.`,
            ).join(
              "\n\n",
            )}\n\nLatin: steady reflection. Greek: Καλημέρα, κόσμε. Cyrillic: Привет, мир.`;
            const contextOptions = {
              baseURL: origin.origin,
              viewport,
              acceptDownloads: true,
            };
            const { context, evidence } = await openGuestEvidence(browser, {
              contextOptions,
              guestSentinels: [longMarker, unrelatedMarker],
              guestApiAllowlist: [],
            });
            try {
              const page = await context.newPage();
              await enterReflection(page, mode, longAnswer, unrelatedMarker);

              const directory = join(
                artifactRoot,
                mode,
                String(viewport.width),
              );
              await mkdir(directory, { recursive: true });
              await evidence.captureViewports(page, {
                directory,
                name: `${mode}-${viewport.width}-complete`,
              });
              await page.setViewportSize(viewport);

              const [pdfDownload] = await Promise.all([
                page.waitForEvent("download"),
                page
                  .getByRole("button", {
                    name: "Download my reflection (PDF)",
                    exact: true,
                  })
                  .click(),
              ]);
              const pdf = await saveDownload(
                pdfDownload,
                directory,
                `${mode}-${viewport.width}`,
                ".pdf",
              );
              assert.equal(pdf.file.subarray(0, 5).toString("ascii"), "%PDF-");
              await assertPdfText(
                pdf.destination,
                join(directory, `${mode}-${viewport.width}.txt`),
                [
                  longMarker,
                  "What are you most grateful for this year?",
                  "Καλημέρα, κόσμε.",
                  "Привет, мир.",
                ],
              );

              const [dataDownload] = await Promise.all([
                page.waitForEvent("download"),
                page
                  .getByRole("button", {
                    name: "Download my reflection (JSON)",
                    exact: true,
                  })
                  .click(),
              ]);
              const data = await saveDownload(
                dataDownload,
                directory,
                `${mode}-${viewport.width}`,
                ".json",
              );
              const portable = JSON.parse(data.file.toString("utf8"));
              assert.equal(portable.completed, true);
              assert.equal(typeof portable.completedAt, "string");
              assert.ok(Number.isFinite(Date.parse(portable.completedAt)));
              assert.equal(portable.responses.gratitude.value, longAnswer);
              assert.ok(JSON.stringify(portable).includes(unrelatedMarker));

              await page
                .getByRole("button", {
                  name: "Create a share card (PNG)",
                  exact: true,
                })
                .click();
              await page
                .getByRole("heading", {
                  name: "Make a reflection card",
                  exact: true,
                })
                .waitFor();
              const highlight = page.getByRole("combobox", {
                name: "Choose a highlight",
                exact: true,
              });
              const downloadPng = page.getByRole("button", {
                name: "Download PNG",
                exact: true,
              });
              const confirmPreview = page.getByRole("button", {
                name: "Confirm this preview",
                exact: true,
              });
              const preview = page.locator(
                'canvas[aria-label*="card preview for"]',
              );

              assert.equal(
                await preview.isVisible(),
                false,
                "card preview must wait for an affirmative highlight selection",
              );
              assert.equal(
                await downloadPng.isDisabled(),
                true,
                "PNG download must wait for an affirmative highlight selection",
              );
              assert.equal(
                await confirmPreview.isDisabled(),
                true,
                "a preview cannot be confirmed before a highlight is selected",
              );
              assert.ok(
                (await highlight.locator("option").count()) >= 3,
                "the placeholder and synthetic answers should be available",
              );

              await highlight.selectOption({ index: 1 });
              await page.waitForFunction(
                (expected) =>
                  document.querySelector("#guest-card-copy")?.value ===
                  expected,
                unrelatedMarker,
              );
              assert.equal(await preview.isVisible(), true);
              await waitForButtonEnabled(page, "Confirm this preview");
              assert.equal(await confirmPreview.isDisabled(), false);
              assert.equal(await downloadPng.isDisabled(), true);
              await confirmPreview.click();
              await page
                .getByRole("button", { name: "Preview confirmed", exact: true })
                .waitFor();
              await waitForButtonEnabled(page, "Download PNG");

              await highlight.selectOption({ index: 2 });
              await page.waitForFunction(
                (expected) =>
                  document.querySelector("#guest-card-copy")?.value ===
                  expected,
                longAnswer,
              );
              const cardText = await page
                .locator("#guest-card-copy")
                .inputValue();
              assert.ok(cardText.includes(longMarker));
              assert.equal(
                cardText.includes(unrelatedMarker),
                false,
                "unselected answer must not enter the card",
              );
              await waitForButtonEnabled(page, "Download PNG", false);
              await waitForButtonEnabled(page, "Confirm this preview");
              await page
                .getByRole("button", {
                  name: "Confirm this preview",
                  exact: true,
                })
                .waitFor();
              assert.equal(
                await downloadPng.isDisabled(),
                true,
                "changing the selected answer must revoke preview confirmation",
              );
              await page
                .getByRole("button", {
                  name: "Confirm this preview",
                  exact: true,
                })
                .click();
              await page
                .getByRole("button", { name: "Preview confirmed", exact: true })
                .waitFor();
              await waitForButtonEnabled(page, "Download PNG");

              await page
                .locator("#guest-card-copy")
                .fill(
                  `${longAnswer}\nA changed draft invalidates confirmation.`,
                );
              await waitForButtonEnabled(page, "Download PNG", false);
              await waitForButtonEnabled(page, "Confirm this preview");
              await page
                .getByRole("button", {
                  name: "Confirm this preview",
                  exact: true,
                })
                .waitFor();
              assert.equal(
                await downloadPng.isDisabled(),
                true,
                "editing card text must revoke preview confirmation",
              );
              await page
                .getByRole("button", {
                  name: "Confirm this preview",
                  exact: true,
                })
                .click();
              await page
                .getByRole("button", { name: "Preview confirmed", exact: true })
                .waitFor();
              await waitForButtonEnabled(page, "Download PNG");

              assert.equal(
                await highlight.evaluate(
                  (select) =>
                    !select.multiple && select.selectedOptions.length === 1,
                ),
                true,
              );

              await evidence.captureViewports(page, {
                directory,
                name: `${mode}-${viewport.width}-selected-card`,
              });
              await page.setViewportSize(viewport);
              const previewBase64 = await preview.evaluate(
                (canvas) => canvas.toDataURL("image/png").split(",")[1],
              );
              const [pngDownload] = await Promise.all([
                page.waitForEvent("download"),
                downloadPng.click(),
              ]);
              const png = await saveDownload(
                pngDownload,
                directory,
                `${mode}-${viewport.width}`,
                ".png",
              );
              assert.equal(
                png.file.subarray(0, 8).toString("hex"),
                "89504e470d0a1a0a",
              );
              assert.deepEqual(
                await comparePngPixels(
                  page,
                  Buffer.from(previewBase64, "base64"),
                  png.file,
                ),
                {
                  width: 1080,
                  height: 1920,
                  pixelMismatches: 0,
                },
              );

              await evidence.flush();
              const counts = evidence.summary();
              t.diagnostic(
                `${mode}@${viewport.width} safe counts: ${JSON.stringify({
                  requests: counts.requests,
                  nonLoopbackRequests: counts.nonLoopbackRequests,
                  apiRequests: counts.apiRequests,
                  guestWriteRequests: counts.guestWriteRequests,
                  sentinelLeaks: counts.sentinelLeaks,
                  consoleErrors: counts.consoleErrors,
                  pageErrors: counts.pageErrors,
                  failedRequests: counts.failedRequests,
                  webSocketFramesSent: counts.webSocketFramesSent,
                  viewportChecks: counts.viewportChecks,
                })}`,
              );
              assert.deepEqual(
                {
                  nonLoopbackRequests: counts.nonLoopbackRequests,
                  apiRequests: counts.apiRequests,
                  unexpectedGuestApiRequests: counts.unexpectedGuestApiRequests,
                  guestWriteRequests: counts.guestWriteRequests,
                  sentinelLeaks: counts.sentinelLeaks,
                  consoleErrors: counts.consoleErrors,
                  pageErrors: counts.pageErrors,
                  failedRequests: counts.failedRequests,
                  http5xxResponses: counts.http5xxResponses,
                  webSocketFramesSent: counts.webSocketFramesSent,
                  inspectionErrors: counts.inspectionErrors,
                  egressGuardErrors: counts.egressGuardErrors,
                },
                {
                  nonLoopbackRequests: 0,
                  apiRequests: 0,
                  unexpectedGuestApiRequests: 0,
                  guestWriteRequests: 0,
                  sentinelLeaks: 0,
                  consoleErrors: 0,
                  pageErrors: 0,
                  failedRequests: 0,
                  http5xxResponses: 0,
                  webSocketFramesSent: 0,
                  inspectionErrors: 0,
                  egressGuardErrors: 0,
                },
              );
              t.diagnostic(
                `saved synthetic PDF, JSON, and PNG artifacts under ${directory}`,
              );
              const summary = await evidence.assertClean({
                viewportWidths: [viewport.width],
              });
              assert.equal(
                summary.nonLoopbackRequests,
                0,
                "guest reflection and exports should remain local",
              );
              assert.equal(
                summary.apiRequests,
                0,
                "guest reflection and exports should not call APIs",
              );
              assert.equal(
                summary.guestWriteRequests,
                0,
                "guest reflection must not issue writes",
              );
            } finally {
              evidence.dispose();
              await context.close();
            }
          });
        }
      } finally {
        await browser.close();
      }
    },
  );
}
