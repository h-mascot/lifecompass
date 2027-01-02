"use client";

import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import { LIFE_AREAS, MODE_INFO, MONTHS, PERIOD_INFO } from "./types";
import type { Question, Reflection } from "./types";
import { QUESTIONS } from "./questions";

type ResponseValue = Reflection["responses"][string]["value"];
type ResponseItem = {
  id: string;
  response: Reflection["responses"][string];
  question?: Question;
};

const ROBOTO_CODEPOINT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [2, 2],
  [13, 13],
  [32, 126],
  [160, 383],
  [399, 399],
  [402, 402],
  [416, 417],
  [431, 432],
  [496, 496],
  [506, 511],
  [536, 539],
  [567, 567],
  [601, 601],
  [700, 700],
  [710, 711],
  [713, 713],
  [728, 733],
  [755, 755],
  [768, 769],
  [771, 771],
  [777, 777],
  [783, 783],
  [803, 803],
  [900, 906],
  [908, 908],
  [910, 929],
  [931, 974],
  [977, 978],
  [982, 982],
  [1024, 1158],
  [1160, 1299],
  [7680, 7681],
  [7742, 7743],
  [7808, 7813],
  [7838, 7838],
  [7840, 7929],
  [8013, 8013],
  [8192, 8203],
  [8208, 8209],
  [8211, 8213],
  [8215, 8222],
  [8224, 8226],
  [8229, 8231],
  [8240, 8240],
  [8242, 8243],
  [8249, 8250],
  [8252, 8252],
  [8260, 8260],
  [8304, 8304],
  [8308, 8334],
  [8355, 8356],
  [8358, 8364],
  [8369, 8369],
  [8377, 8378],
  [8380, 8381],
  [8385, 8385],
  [8453, 8453],
  [8467, 8467],
  [8470, 8470],
  [8482, 8482],
  [8486, 8486],
  [8494, 8494],
  [8539, 8542],
  [8706, 8706],
  [8710, 8710],
  [8719, 8719],
  [8721, 8722],
  [8730, 8730],
  [8734, 8734],
  [8747, 8747],
  [8776, 8776],
  [8800, 8800],
  [8804, 8805],
  [9632, 9632],
  [9674, 9675],
  [9679, 9679],
  [60929, 60930],
  [63171, 63171],
  [64257, 64260],
  [65279, 65279],
  [65532, 65533],
];

function answerText(value: ResponseValue, questionId?: string): string {
  if (typeof value === "string") return value || "No answer recorded.";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value))
    return value.length ? value.join("\n") : "No answer recorded.";

  const entries = Object.entries(value);
  const orderedEntries =
    questionId === "calendar"
      ? [
          ...MONTHS.flatMap((month) =>
            Object.hasOwn(value, month)
              ? [[month, value[month]] as [string, number | string]]
              : [],
          ),
          ...entries.filter(([id]) => !MONTHS.includes(id)),
        ]
      : entries;
  const lines = orderedEntries.map(([id, answer]) => {
    const label = LIFE_AREAS.find((area) => area.id === id)?.name ?? id;
    return `${label}: ${answer}`;
  });
  return lines.length ? lines.join("\n") : "No answer recorded.";
}

function responseGroups(reflection: Reflection) {
  const questions = new Map(
    QUESTIONS.map((question) => [question.id, question]),
  );
  const order = new Map(
    QUESTIONS.map((question, index) => [question.id, index]),
  );
  const responses: ResponseItem[] = Object.entries(reflection.responses)
    .map(([id, response]) => ({
      id,
      response,
      question: questions.get(response.questionId) ?? questions.get(id),
    }))
    .sort((left, right) => {
      const leftOrder =
        order.get(left.question?.id ?? left.id) ?? Number.MAX_SAFE_INTEGER;
      const rightOrder =
        order.get(right.question?.id ?? right.id) ?? Number.MAX_SAFE_INTEGER;
      return leftOrder - rightOrder || left.id.localeCompare(right.id);
    });
  return {
    past: responses.filter((item) => item.question?.section === "past"),
    future: responses.filter((item) => item.question?.section === "future"),
    other: responses.filter((item) => !item.question),
  };
}

function documentDefinition(reflection: Reflection): TDocumentDefinitions {
  const { past, future, other } = responseGroups(reflection);
  const content: Content[] = [
    { text: "Life Compass", style: "title" },
    {
      text: `${reflection.year} · ${reflection.periodLabel || PERIOD_INFO[reflection.period].name} · ${MODE_INFO[reflection.mode].name}`,
      style: "subtitle",
      margin: [0, 0, 0, 24],
    },
  ];

  const appendSection = (
    label: string,
    items: ResponseItem[],
    pageBreak = false,
  ) => {
    if (!items.length) return;
    content.push({
      text: label,
      style: "section",
      headlineLevel: 1,
      ...(pageBreak ? { pageBreak: "before" as const } : {}),
    });
    for (const { id, response, question } of items) {
      content.push(
        { text: question?.title ?? id, style: "question", headlineLevel: 2 },
        ...(question?.prompt
          ? [{ text: question.prompt, style: "prompt" as const }]
          : []),
        {
          text: answerText(response.value, response.questionId),
          style: "answer",
          margin: [0, 0, 0, 18],
        },
      );
    }
  };

  appendSection("Looking back", past);
  appendSection("Looking ahead", future, past.length > 0);
  appendSection("Other responses", other, past.length + future.length > 0);
  if (!past.length && !future.length && !other.length)
    content.push({ text: "No answers recorded yet.", style: "answer" });

  return {
    pageSize: "A4",
    pageMargins: [54, 54, 54, 52],
    content,
    defaultStyle: {
      font: "Roboto",
      fontSize: 11,
      color: "#152e39",
      lineHeight: 1.35,
    },
    styles: {
      title: {
        fontSize: 25,
        bold: true,
        color: "#135c60",
        margin: [0, 0, 0, 6],
      },
      subtitle: { fontSize: 10, color: "#526873" },
      section: {
        fontSize: 14,
        bold: true,
        color: "#135c60",
        margin: [0, 0, 0, 12],
      },
      question: {
        fontSize: 12,
        bold: true,
        color: "#152e39",
        margin: [0, 8, 0, 5],
      },
      prompt: {
        fontSize: 9,
        italics: true,
        color: "#526873",
        margin: [0, 0, 0, 5],
      },
      answer: {
        fontSize: 11,
        color: "#223d47",
        lineHeight: 1.4,
        wordBreak: "break-all",
      },
    },
    footer: (page, pages) => ({
      columns: [
        { text: "Life Compass", alignment: "left" },
        { text: `${page} / ${pages}`, alignment: "right" },
      ],
      margin: [54, 12, 54, 0],
      fontSize: 8,
      color: "#526873",
    }),
    pageBreakBefore: (node, queries) =>
      node.headlineLevel === 2 &&
      queries.getFollowingNodesOnPage().length === 0,
  };
}

function hasRobotoGlyph(codePoint: number): boolean {
  let lower = 0;
  let upper = ROBOTO_CODEPOINT_RANGES.length - 1;
  while (lower <= upper) {
    const middle = (lower + upper) >>> 1;
    const [start, end] = ROBOTO_CODEPOINT_RANGES[middle];
    if (codePoint < start) upper = middle - 1;
    else if (codePoint > end) lower = middle + 1;
    else return true;
  }
  return false;
}

function needsDeviceFontFallback(reflection: Reflection): boolean {
  const groups = responseGroups(reflection);
  const text = [
    "Life Compass",
    String(reflection.year),
    reflection.periodLabel || PERIOD_INFO[reflection.period].name,
    MODE_INFO[reflection.mode].name,
    ...[...groups.past, ...groups.future, ...groups.other].flatMap(
      ({ id, response, question }) => [
        question?.title ?? id,
        question?.prompt ?? "",
        answerText(response.value, response.questionId),
      ],
    ),
  ].join("\n");
  return [...text].some((character) => {
    const codePoint = character.codePointAt(0)!;
    return codePoint >= 32 && !hasRobotoGlyph(codePoint);
  });
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function printableHtml(
  reflection: Reflection,
  showPrintButton = true,
): string {
  const { past, future, other } = responseGroups(reflection);
  const section = (label: string, items: ResponseItem[], className = "") => {
    if (!items.length) return "";
    const responses = items
      .map(({ id, response, question }) => {
        const prompt = question?.prompt
          ? `<p class="prompt">${escapeHtml(question.prompt)}</p>`
          : "";
        return `<article class="response"><h2>${escapeHtml(question?.title ?? id)}</h2>${prompt}<pre class="answer">${escapeHtml(answerText(response.value, response.questionId))}</pre></article>`;
      })
      .join("");
    return `<section class="${className}"><h1>${escapeHtml(label)}</h1>${responses}</section>`;
  };
  const subtitle = `${reflection.year} · ${reflection.periodLabel || PERIOD_INFO[reflection.period].name} · ${MODE_INFO[reflection.mode].name}`;
  const printControl = showPrintButton
    ? `<button id="print" type="button">Print / Save as PDF</button>`
    : `<p class="print-instructions">In your browser, choose File → Print (⌘P or Ctrl+P), then select Save as PDF.</p>`;
  const sections = [
    section("Looking back", past),
    section("Looking ahead", future, past.length ? "future" : ""),
    section(
      "Other responses",
      other,
      past.length + future.length ? "future" : "",
    ),
  ].join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Life Compass · ${escapeHtml(subtitle)}</title>
  <style>
    :root { color-scheme: light; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #152e39; }
    body { max-width: 780px; margin: 32px auto; padding: 0 24px; line-height: 1.5; }
    h1, h2 { color: #135c60; break-after: avoid; }
    h1 { font-size: 1.2rem; margin: 28px 0 14px; }
    h2 { font-size: 1rem; margin: 20px 0 4px; }
    .subtitle { color: #526873; }
    .notice { border: 1px solid #9bb8b8; border-radius: 8px; padding: 14px 16px; margin: 22px 0; background: #f2f8f7; }
    .notice p { margin: 0 0 10px; }
    .notice button { font: inherit; padding: 7px 12px; }
    .prompt { color: #526873; font-size: .9rem; margin: 2px 0 6px; }
    .answer { font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0 0 18px; }
    @page { size: A4; margin: 18mm; }
    @media print {
      body { max-width: none; margin: 0; padding: 0; }
      .notice { display: none; }
      .future { break-before: page; }
    }
  </style>
</head>
<body>
  <header><h1>Life Compass</h1><p class="subtitle">${escapeHtml(subtitle)}</p></header>
  <aside class="notice"><p>Some characters in this reflection aren’t in the direct PDF font. This local print view uses fonts installed on this device.</p>${printControl}</aside>
  <main>${sections || "<p>No answers recorded yet.</p>"}</main>
</body>
</html>`;
}

function openPrintableFallback(reflection: Reflection): void {
  const printableWindow = window.open("", "_blank");
  if (!printableWindow) {
    saveBlob(
      new Blob([printableHtml(reflection, false)], {
        type: "text/html;charset=utf-8",
      }),
      filename(reflection, "print.html"),
    );
    return;
  }

  const html = printableHtml(reflection);
  printableWindow.opener = null;
  printableWindow.document.open();
  printableWindow.document.write(html);
  printableWindow.document.close();
  printableWindow.document
    .getElementById("print")
    ?.addEventListener("click", () => {
      printableWindow.focus();
      printableWindow.print();
    });
}

function filename(
  reflection: Reflection,
  extension: "json" | "pdf" | "print.html",
) {
  return `life-compass-${reflection.year}-${reflection.period}.${extension}`;
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function downloadPdf(
  reflection: Reflection,
  options: { confirmStillValid?: () => boolean } = {},
): Promise<void> {
  const confirmStillValid = options.confirmStillValid;
  if (needsDeviceFontFallback(reflection)) {
    if (confirmStillValid && !confirmStillValid()) {
      throw new Error("This reflection can no longer be exported from this tab.");
    }
    openPrintableFallback(reflection);
    return;
  }
  const [pdfModule, fontsModule] = await Promise.all([
    import("pdfmake/build/pdfmake"),
    import("pdfmake/build/vfs_fonts"),
  ]);
  const pdfMake = pdfModule.default;
  pdfMake.addVirtualFileSystem(fontsModule.default);
  const blob = await pdfMake
    .createPdf(documentDefinition(reflection))
    .getBlob();
  // Generation takes time; the identity state can move between initiation
  // and this handoff, so re-check right before anything leaves the tab.
  if (confirmStillValid && !confirmStillValid()) {
    throw new Error("This reflection can no longer be exported from this tab.");
  }
  saveBlob(blob, filename(reflection, "pdf"));
}

export async function downloadData(
  reflection: Reflection,
  options: { confirmStillValid?: () => boolean } = {},
): Promise<void> {
  const data = JSON.stringify(reflection, null, 2);
  if (options.confirmStillValid && !options.confirmStillValid()) {
    throw new Error("This reflection can no longer be exported from this tab.");
  }
  saveBlob(
    new Blob([data], { type: "application/json;charset=utf-8" }),
    filename(reflection, "json"),
  );
}
