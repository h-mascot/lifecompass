import Link from "next/link";
import { Icon } from "@/components/Frame";
import { MODE_INFO, type Mode } from "@/lib/types";

const modes: { key: Mode; detail: string }[] = [
  {
    key: "quick",
    detail: "The essentials: moments, words, and hopes you want to carry forward.",
  },
  {
    key: "ok",
    detail: "A balanced pass through the year’s highs, hard parts, and next intentions.",
  },
  {
    key: "deep",
    detail: "Room for the months, the people, and the life areas that shaped your year.",
  },
];

export function HomeModes() {
  return (
    <section className="homeModes" id="modes" aria-labelledby="modes-title">
      <div className="homeSectionHeading">
        <div>
          <p className="homeEyebrow">THREE WAYS TO BEGIN</p>
          <h2 id="modes-title">Choose the depth that feels right.</h2>
        </div>
        <p>
          There’s no perfect pace. Start small, take your time, or come back to
          the longer questions when you’re ready.
        </p>
      </div>

      <div className="homeModeGrid">
        {modes.map(({ key, detail }, index) => {
          const mode = MODE_INFO[key];
          return (
            <Link
              className="homeMode"
              href={`/guest?mode=${key}`}
              key={key}
              aria-label={`${mode.name}, about ${mode.time.replace("~", "")}`}
            >
              <div className="homeModeMeta">
                <span>0{index + 1} / REFLECT</span>
                <span>{mode.time}</span>
              </div>
              <h3>{mode.name}</h3>
              <p>{detail}</p>
              <span className="homeModeAction">
                Begin {mode.name} <Icon name="Arrow" />
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

export function HomeExamples() {
  return (
    <section className="homeExamples" id="examples" aria-labelledby="examples-title">
      <div className="homeExamplesCopy">
        <p className="homeEyebrow">A LOOK INSIDE</p>
        <h2 id="examples-title">From a thought you write to a direction you choose.</h2>
        <p>
          A gentle prompt helps you get started. Your own words shape the
          reflection, the keepsake, and any next step you decide to take.
        </p>
        <div
          className="homeCoachSample"
          role="group"
          aria-label="Example coaching conversation using synthetic text"
        >
          <div className="homeCoachLabel">
            <span>OPTIONAL COACH</span>
            <span>EXAMPLE</span>
          </div>
          <p className="homeCoachYou">“I want more unhurried time outside.”</p>
          <p className="homeCoachReply">
            What small change could make one afternoon easier to protect?
          </p>
        </div>
      </div>

      <div className="homeExamplesVisual">
        <article className="homeJournalPage">
          <div className="homeJournalMeta">
            <span>SAMPLE REFLECTION · SYNTHETIC TEXT</span>
            <span>PAST YEAR</span>
          </div>
          <p className="homeJournalPrompt">What do you want to remember?</p>
          <p className="homeJournalAnswer">
            “The Thursday walks after dinner. No one was in a hurry to get home.”
          </p>
          <div className="homeJournalRule" />
          <p className="homeJournalCarry">
            What I want to carry forward
            <strong>Make more room for being present.</strong>
          </p>
          <div className="homeJournalFooter">
            <span>YOUR YEAR, YOUR WORDS</span>
            <span>02</span>
          </div>
        </article>

        <article className="homeHighlight" aria-label="Example highlight card">
          <div className="homeHighlightTop">
            <span>HIGHLIGHT CARD</span>
            <span>EXAMPLE</span>
          </div>
          <p>MY WORD FOR THE YEAR AHEAD</p>
          <h3>Steady</h3>
          <div className="homeHighlightBottom">
            <span>A word to return to</span>
            <span>Life Compass</span>
          </div>
        </article>
      </div>
    </section>
  );
}

export function HomeKeeps() {
  return (
    <section className="homeKeeps" id="privacy" aria-labelledby="keeps-title">
      <div className="homeKeepsIntro">
        <p className="homeEyebrow">KEEP WHAT MATTERS</p>
        <h2 id="keeps-title">Private in this tab. Ready when you export.</h2>
        <p>
          This preview holds answers only in the current tab. Leaving or
          reloading clears them; downloads are available before you go.
        </p>
      </div>
      <div className="homeKeepsGrid">
        <article>
          <span>01</span>
          <h3>Only in this tab</h3>
          <p>Answers clear when you leave or reload this preview.</p>
        </article>
        <article>
          <span>02</span>
          <h3>Take your copy</h3>
          <p>Download your full reflection as a print-ready PDF. A JSON copy is optional.</p>
        </article>
        <article>
          <span>03</span>
          <h3>Choose what you share</h3>
          <p>
            Make a card from one highlight, review it, and redact details before
            export.
          </p>
        </article>
        <article>
          <span>04</span>
          <h3>Coaching stays optional</h3>
          <p>
            If you turn on coaching, the model can receive your purpose, plan,
            recent logs, current journal answers, reviews, coaching notes and
            any proposal you share.
          </p>
        </article>
      </div>
      <div className="homeFinalCta">
        <div>
          <p className="homeEyebrow">BEGIN WHERE YOU ARE</p>
          <h2>Your next page is yours to write.</h2>
        </div>
        <div className="homeFinalActions">
          <Link className="homePrimary" href="/guest?mode=quick">
            Start a reflection <Icon name="Arrow" />
          </Link>
          <Link className="homeResume" href="/guest">
            Choose a reflection pace
          </Link>
        </div>
      </div>
    </section>
  );
}
