import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Clock3, ExternalLink, Mail, MapPin } from "lucide-react";

import { StructuredData } from "@/components/structured-data";
import { buildPageMetadata, buildPageStructuredData } from "@/lib/seo";
import { isSimulatorModeEnabled } from "@/lib/simulators/config";

import "./simulators.css";

const title = "Find Indoor Golf Simulators Near You";
const description =
  "Find indoor golf simulators near you, check available bay times and get free email alerts when a matching session opens at a supported venue. Book direct.";
const path = "/golf-simulators";

export const metadata = buildPageMetadata({ title, description, path });

const structuredData = buildPageStructuredData({
  name: title,
  description,
  path,
  type: "WebPage",
  breadcrumbs: [
    { name: "Home", path: "/" },
    { name: "Indoor golf simulators", path }
  ]
});

const searchHref = "/search?mode=SIMULATOR";

export default function GolfSimulatorsPage() {
  const enabled = isSimulatorModeEnabled();

  return (
    <main className="simulators-page">
      <StructuredData data={structuredData} />
      <section className="simulators-hero" aria-labelledby="simulators-title">
        <Image
          alt="Illustrative indoor golf simulator bay with a golfer practicing"
          className="simulators-hero-image"
          src="/images/indoor-golf-simulator-hero.webp"
          fill
          priority
          sizes="100vw"
        />
        <div className="simulators-hero-shade" aria-hidden="true" />
        <div className="simulators-hero-content">
          <p className="simulators-brand">Tee Time Spot</p>
          <p className="simulators-kicker">Indoor golf, on your time</p>
          <h1 id="simulators-title">Find indoor golf simulators near you.</h1>
          <p className="simulators-hero-copy">
            Favorite spot booked up? Check nearby bay times and get a free email alert
            when a session fits your schedule at a supported venue.
          </p>
          {enabled ? (
            <Link
              className="button button-primary simulators-primary-cta"
              data-analytics-event="start_search_clicked"
              data-analytics-mode="SIMULATOR"
              href={searchHref}
            >
              Find simulator venues <ArrowRight size={17} aria-hidden="true" />
            </Link>
          ) : (
            <p className="simulators-unavailable" role="status">
              Simulator search and alerts are temporarily unavailable. You can still use this page
              to plan your next indoor session.
            </p>
          )}
        </div>
        <p className="simulators-image-caption">Illustrative image; venue availability varies.</p>
      </section>

      <section className="simulators-intro" aria-labelledby="simulators-intro-title">
        <p className="eyebrow">The useful part</p>
        <h2 id="simulators-intro-title">One place to start. The venue handles the booking.</h2>
        <p>
          See nearby simulators on one map. If a time works, follow the link to the venue.
          If you’re still looking, save an alert and we’ll email you the official booking link
          when we find a match.
        </p>
      </section>

      <section className="simulators-steps" aria-label="How indoor golf alerts work">
        <div className="simulators-step">
          <span className="simulators-step-number">01</span>
          <MapPin size={26} strokeWidth={1.5} aria-hidden="true" />
          <h2>Find your venues</h2>
          <p>Enter your town or ZIP to see nearby simulators and check bay times where available.</p>
        </div>
        <div className="simulators-step">
          <span className="simulators-step-number">02</span>
          <Clock3 size={26} strokeWidth={1.5} aria-hidden="true" />
          <h2>Save your window</h2>
          <p>Choose a date, time range and session length. Tap “Notify me” at your preferred venue, sign in and save your alert.</p>
        </div>
        <div className="simulators-step">
          <span className="simulators-step-number">03</span>
          <Mail size={26} strokeWidth={1.5} aria-hidden="true" />
          <h2>Book with the venue</h2>
          <p>At supported venues, a matching opening can trigger an email. Follow the official link and book direct.</p>
        </div>
      </section>

      <section className="simulators-coverage" aria-labelledby="simulators-coverage-title">
        <div>
          <p className="eyebrow">Clear expectations</p>
          <h2 id="simulators-coverage-title">Which venues can send me alerts?</h2>
        </div>
        <div className="simulators-coverage-copy">
          <p>
            Some venues appear on the map before we can check their calendar. If verification is
            pending, you can save an alert and we’ll confirm whether we can check that venue.
            For venues marked “Automatic alerts unavailable,” check directly with the venue.
          </p>
          <p>
            Prices, session lengths, group limits, and booking rules vary by venue. Availability is
            first come, first served. Confirm the details on the official booking page before paying.
          </p>
          <Link className="simulators-text-link" href="/guides/booking-indoor-golf">
            Read the indoor golf booking guide <ExternalLink size={16} aria-hidden="true" />
          </Link>
        </div>
      </section>

      <section className="simulators-faq" aria-labelledby="simulators-faq-title">
        <div className="simulators-faq-inner">
          <p className="eyebrow">Good to know</p>
          <h2 id="simulators-faq-title">Before you head to the bay.</h2>
          <div className="simulators-faq-list">
            <div>
              <h3>Can I book the simulator here?</h3>
              <p>No. Tee Time Spot sends an alert with the official booking link. You choose and pay for the session directly with the venue.</p>
            </div>
            <div>
              <h3>What length of session does an alert watch for?</h3>
              <p>Leave “Number of hours” on “Any” to see all supported lengths, or choose a length such as a 60-minute session. The whole session must fit your time window.</p>
            </div>
            <div>
              <h3>Does selecting four players confirm the bay fits four?</h3>
              <p>No. The player count saves your plans but does not verify or filter for a venue&apos;s capacity. Confirm the limit with the venue.</p>
            </div>
            <div>
              <h3>Why can I save a venue that is not sending openings yet?</h3>
              <p>We may still be checking whether we can read that venue’s calendar. A pending check doesn’t mean the bays are full.</p>
            </div>
          </div>
        </div>
      </section>

      <section className="simulators-final" aria-labelledby="simulators-final-title">
        <p className="eyebrow">Ready for a bay?</p>
        <h2 id="simulators-final-title">Spend less time checking calendars.</h2>
        {enabled ? (
          <Link
            className="button button-primary"
            data-analytics-event="start_search_clicked"
            data-analytics-mode="SIMULATOR"
            href={searchHref}
          >
            Find simulator venues <ArrowRight size={17} aria-hidden="true" />
          </Link>
        ) : (
          <p>Simulator search and alerts are temporarily unavailable. Check back later.</p>
        )}
      </section>
    </main>
  );
}
