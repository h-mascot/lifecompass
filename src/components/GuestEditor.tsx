"use client";

import { useEffect, useRef, useState } from "react";
import { getQuestionsForMode } from "@/lib/questions";
import {
  MODE_INFO,
  PERIOD_INFO,
  type Question,
  type Reflection,
  type JourneyResponse,
} from "@/lib/types";
import styles from "./GuestEditor.module.css";
import { AnswerField, BrandMark, GuestReview } from "./GuestEditorHelpers";

export type GuestEditorProps = {
  reflection: Reflection;
  onChange: (next: Reflection) => void;
  onFinish: () => void;
};

export default function GuestEditor({
  reflection,
  onChange,
  onFinish,
}: GuestEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const focusHeadingAfterTransition = useRef(false);
  const questions = getQuestionsForMode(reflection.mode);
  const currentIndex = Math.min(
    Math.max(0, reflection.progress),
    Math.max(0, questions.length - 1),
  );
  const [reviewing, setReviewing] = useState(false);
  const [editingFromReview, setEditingFromReview] = useState(false);
  const currentQuestion = questions[currentIndex];

  useEffect(() => {
    if (!focusHeadingAfterTransition.current) return;
    const heading = rootRef.current?.querySelector("h1");
    if (!heading) return;
    heading.scrollIntoView({ block: "start" });
    heading.focus({ preventScroll: true });
    focusHeadingAfterTransition.current = false;
  }, [currentIndex, reviewing]);

  function updateReflection(next: Partial<Reflection>) {
    onChange({ ...reflection, ...next });
  }

  function updateAnswer(question: Question, value: JourneyResponse["value"]) {
    updateReflection({
      responses: {
        ...reflection.responses,
        [question.id]: {
          questionId: question.id,
          value,
          updatedAt: new Date(),
        },
      },
    });
  }

  function moveTo(index: number) {
    focusHeadingAfterTransition.current = true;
    updateReflection({ progress: index });
  }

  function advance() {
    if (currentIndex >= questions.length - 1) {
      focusHeadingAfterTransition.current = true;
      setReviewing(true);
      setEditingFromReview(false);
    } else moveTo(currentIndex + 1);
  }

  function returnToReview() {
    focusHeadingAfterTransition.current = true;
    setReviewing(true);
    setEditingFromReview(false);
  }

  if (!currentQuestion) {
    return (
      <div ref={rootRef} className={styles.root}>
        <p role="status">There are no questions in this reflection.</p>
        <button
          className={styles.primaryButton}
          type="button"
          onClick={onFinish}
        >
          Finish reflection
        </button>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={styles.root}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <BrandMark />
          <span>Life Compass</span>
        </div>
        <div className={styles.reflectionMeta}>
          <span>
            {reflection.periodLabel || PERIOD_INFO[reflection.period].name}
          </span>
          <span>
            {reflection.year} · {MODE_INFO[reflection.mode].name}
          </span>
        </div>
      </header>

      {reviewing ? (
        <GuestReview
          questions={questions}
          responses={reflection.responses}
          onEdit={(index) => {
            moveTo(index);
            setEditingFromReview(true);
            setReviewing(false);
          }}
          onBack={() => {
            focusHeadingAfterTransition.current = true;
            setEditingFromReview(false);
            setReviewing(false);
          }}
          onFinish={onFinish}
        />
      ) : (
        <section
          className={styles.questionArea}
          aria-labelledby={`guest-title-${currentQuestion.id}`}
        >
          <div className={styles.progressHeader}>
            <div>
              <p className={styles.eyebrow}>
                {currentQuestion.section === "past"
                  ? "Looking back"
                  : "Looking ahead"}
              </p>
              <p className={styles.stepCount} aria-live="polite">
                Question {currentIndex + 1} of {questions.length}
              </p>
            </div>
            <progress
              className={styles.progress}
              value={currentIndex + 1}
              max={questions.length}
              aria-label={`Question ${currentIndex + 1} of ${questions.length}`}
            />
          </div>

          <article className={styles.questionCard}>
            <h1 id={`guest-title-${currentQuestion.id}`} tabIndex={-1}>
              {currentQuestion.title}
            </h1>
            <p
              id={`guest-prompt-${currentQuestion.id}`}
              className={styles.prompt}
            >
              {currentQuestion.prompt}
            </p>
            {currentQuestion.quote && (
              <blockquote className={styles.quote}>
                {currentQuestion.quote}
              </blockquote>
            )}
            <AnswerField
              question={currentQuestion}
              value={reflection.responses[currentQuestion.id]?.value}
              onAnswer={(value) => updateAnswer(currentQuestion, value)}
            />
          </article>

          <div className={styles.actions}>
            {editingFromReview ? (
              <button
                className={styles.secondaryButton}
                type="button"
                onClick={returnToReview}
              >
                Back to review
              </button>
            ) : (
              <button
                className={styles.secondaryButton}
                type="button"
                disabled={currentIndex === 0}
                onClick={() => moveTo(currentIndex - 1)}
              >
                Back
              </button>
            )}
            <div className={styles.forwardActions}>
              <button
                className={styles.skipButton}
                type="button"
                onClick={advance}
              >
                Skip
              </button>
              <button
                className={styles.primaryButton}
                type="button"
                onClick={advance}
              >
                {currentIndex === questions.length - 1
                  ? "Review answers"
                  : "Next"}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
