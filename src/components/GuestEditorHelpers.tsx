import {
  LIFE_AREAS,
  MONTHS,
  type JourneyResponse,
  type Question,
  type Reflection,
} from "@/lib/types";
import styles from "./GuestEditor.module.css";

function recordOfNumbers(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => typeof item === "number"),
  );
}

function recordOfStrings(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => typeof item === "string"),
  );
}

function answerSummary(question: Question, value: unknown): string {
  if (question.type === "rating") {
    const scores = recordOfNumbers(value);
    const rows = LIFE_AREAS.flatMap(({ id, name }) =>
      scores[id] === undefined ? [] : [`${name}: ${scores[id]} / 10`],
    );
    return rows.length ? rows.join("\n") : "No answer yet";
  }

  if (question.type === "calendar") {
    const months = recordOfStrings(value);
    const rows = MONTHS.flatMap((month) =>
      months[month]?.trim() ? [`${month}: ${months[month]}`] : [],
    );
    return rows.length ? rows.join("\n") : "No answer yet";
  }

  if (Array.isArray(value)) {
    const rows = value.filter(
      (item): item is string =>
        typeof item === "string" && item.trim().length > 0,
    );
    return rows.length ? rows.join("\n") : "No answer yet";
  }

  return typeof value === "string" && value.trim() ? value : "No answer yet";
}

export function BrandMark() {
  return (
    <svg viewBox="0 0 44 44" aria-hidden="true" className={styles.brandMark}>
      <circle cx="22" cy="22" r="19" />
      <path d="M22 1v6m21 15h-6M22 43v-6M1 22h6" />
      <path d="M11 33l6-16 10 10z" className={styles.brandFill} />
      <path d="M33 11L17 17l10 10z" className={styles.brandRust} />
      <circle cx="22" cy="22" r="2.5" className={styles.brandCenter} />
    </svg>
  );
}

export function AnswerField({
  question,
  value,
  onAnswer,
}: {
  question: Question;
  value: unknown;
  onAnswer: (next: JourneyResponse["value"]) => void;
}) {
  const promptId = `guest-prompt-${question.id}`;

  if (question.type === "rating") {
    const scores = recordOfNumbers(value);
    return (
      <fieldset className={styles.ratingFields} aria-describedby={promptId}>
        <legend>Rate each area from 1 to 10</legend>
        {LIFE_AREAS.map(({ id, name }) => (
          <label className={styles.ratingField} key={id}>
            <span>{name}</span>
            <select
              aria-label={`${name} rating`}
              autoComplete="off"
              value={scores[id] ?? ""}
              onChange={(event) => {
                const next = { ...scores };
                if (event.target.value === "") delete next[id];
                else next[id] = Number(event.target.value);
                onAnswer(next);
              }}
            >
              <option value="">Not rated</option>
              {Array.from({ length: 10 }, (_, index) => index + 1).map(
                (score) => (
                  <option value={score} key={score}>
                    {score}
                  </option>
                ),
              )}
            </select>
          </label>
        ))}
      </fieldset>
    );
  }

  if (question.type === "calendar") {
    const months = recordOfStrings(value);
    return (
      <fieldset className={styles.monthFields} aria-describedby={promptId}>
        <legend>Moments by month</legend>
        {MONTHS.map((month) => (
          <label key={month}>
            <span>{month}</span>
            <input
              type="text"
              autoComplete="off"
              value={months[month] ?? ""}
              onChange={(event) =>
                onAnswer({ ...months, [month]: event.target.value })
              }
            />
          </label>
        ))}
      </fieldset>
    );
  }

  if (question.type === "list") {
    const items = Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
    return (
      <>
        <label
          className={styles.fieldLabel}
          htmlFor={`guest-answer-${question.id}`}
        >
          Your thoughts <span>One item per line</span>
        </label>
        <textarea
          id={`guest-answer-${question.id}`}
          aria-describedby={promptId}
          autoComplete="off"
          rows={6}
          placeholder={question.placeholder ?? "Write one thought per line"}
          value={items.join("\n")}
          onChange={(event) => onAnswer(event.target.value.split("\n"))}
        />
      </>
    );
  }

  if (question.type === "word") {
    return (
      <>
        <label
          className={styles.fieldLabel}
          htmlFor={`guest-answer-${question.id}`}
        >
          Your answer
        </label>
        <input
          id={`guest-answer-${question.id}`}
          type="text"
          autoComplete="off"
          aria-describedby={promptId}
          placeholder={question.placeholder}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onAnswer(event.target.value)}
        />
      </>
    );
  }

  return (
    <>
      <label
        className={styles.fieldLabel}
        htmlFor={`guest-answer-${question.id}`}
      >
        Your thoughts
      </label>
      <textarea
        id={`guest-answer-${question.id}`}
        aria-describedby={promptId}
        autoComplete="off"
        className={question.type === "text" ? styles.shortAnswer : undefined}
        rows={question.type === "text" ? 2 : 7}
        placeholder={question.placeholder}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onAnswer(event.target.value)}
      />
    </>
  );
}

export function GuestReview({
  questions,
  responses,
  onEdit,
  onBack,
  onFinish,
}: {
  questions: Question[];
  responses: Reflection["responses"];
  onEdit: (index: number) => void;
  onBack: () => void;
  onFinish: () => void;
}) {
  return (
    <section className={styles.review} aria-labelledby="guest-review-title">
      <p className={styles.eyebrow}>Your reflection</p>
      <h1 id="guest-review-title" tabIndex={-1}>
        Take a look back
      </h1>
      <p className={styles.intro}>
        Add anything you like, or finish with a few answers still blank.
      </p>
      <ol className={styles.reviewList}>
        {questions.map((question, index) => {
          const value = responses[question.id]?.value;
          return (
            <li className={styles.reviewItem} key={question.id}>
              <div>
                <span className={styles.reviewIndex}>
                  {String(index + 1).padStart(2, "0")}
                </span>
                <h2>{question.title}</h2>
                <p className={styles.answerSummary}>
                  {answerSummary(question, value)}
                </p>
              </div>
              <button
                className={styles.editButton}
                type="button"
                onClick={() => onEdit(index)}
                aria-label={`Edit ${question.title}`}
              >
                Edit
              </button>
            </li>
          );
        })}
      </ol>
      <div className={styles.actions}>
        <button
          className={styles.secondaryButton}
          type="button"
          onClick={onBack}
        >
          Back to questions
        </button>
        <button
          className={styles.primaryButton}
          type="button"
          onClick={onFinish}
        >
          Finish reflection
        </button>
      </div>
    </section>
  );
}
