import Image from "next/image";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Brand, Icon, Theme } from "@/components/Frame";
import { HomeExamples, HomeKeeps, HomeModes } from "@/components/HomeSections";
import { sessionCookieName } from "@/lib/auth";
import "./home.css";

export const metadata = {
  title: "Life Compass — A year, in your own words",
  description:
    "A guided year reflection to notice what mattered and choose what you want to carry forward. Start as a guest, at your own pace.",
};

export default function Home() {
  if (cookies().has(sessionCookieName())) redirect("/dashboard");

  return (
    <div className="homePage">
      <Link className="homeSkip" href="#home-main">
        Skip to content
      </Link>

      <header className="homeHeader">
        <div className="homeHeaderInner">
          <Link className="homeBrandLink" href="/" aria-label="Life Compass home">
            <Brand />
          </Link>
          <nav className="homeNavLinks" aria-label="Main navigation">
            <Link href="#modes">Choose a pace</Link>
            <Link href="#examples">See an example</Link>
          </nav>
          <div className="homeNavActions">
            <Theme />
            <Link className="homeSignIn" href="/auth">
              Sign in
            </Link>
          </div>
        </div>
      </header>

      <div className="homeMain" id="home-main">
        <section className="homeHero" aria-labelledby="home-title">
          <div className="homeHeroCopy">
            <p className="homeEyebrow">
              <span aria-hidden="true" /> A PRIVATE YEAR REFLECTION
            </p>
            <h1 id="home-title">
              The year you lived, <em>in your own words.</em>
            </h1>
            <p className="homeLead">
              Gather the moments that mattered, notice what they taught you, and
              choose what to carry into the year ahead.
            </p>
            <p className="homeGuestNote">
              Guest answers stay in the current tab. Leaving or reloading
              clears unsaved answers.
            </p>
            <div className="homeHeroActions">
              <Link className="homePrimary" href="/guest?mode=quick">
                Start without an account <Icon name="Arrow" />
              </Link>
              <Link className="homeResume" href="/guest">
                Choose a reflection pace
              </Link>
            </div>
          </div>

          <div className="homeHeroVisual">
            <div className="homeHeroImage">
              <Image
                src="/life-compass-journal.jpg"
                alt="An open cream-paper journal and brass compass in soft morning light"
                fill
                priority
                sizes="(max-width: 820px) 100vw, 49vw"
              />
            </div>
            <div className="homeImageCaption">
              <span>PAST YEAR · PRESENT MOMENT · NEXT DIRECTION</span>
              <span aria-hidden="true">01—03</span>
            </div>
          </div>
        </section>
        <HomeModes />
        <HomeExamples />
        <HomeKeeps />
      </div>

      <footer className="homeFooter">
        <Link className="homeFooterBrand" href="/">
          Life Compass
        </Link>
        <p>A little time to see where you’ve been, and where you want to go.</p>
        <Link href="/auth">Sign in</Link>
      </footer>
    </div>
  );
}
