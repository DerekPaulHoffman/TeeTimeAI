import type { Metadata } from "next";
import { Fragment } from "react";
import "../../knowledge.css";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { ArrowRight, Bell, CalendarClock, CheckCircle2, ExternalLink, MapPin } from "lucide-react";

import { CourseProfileActions } from "@/components/course-profile-actions";
import { CourseHistorySection } from "@/components/course-history";
import { getCourseHistory } from "@/lib/course-profiles/history";
import { KnowledgePageTracker } from "@/components/knowledge-page-tracker";
import { StructuredData } from "@/components/structured-data";
import {
  getBookingWindowPresentation,
  getCourseGuideTitle,
  getInPersonOrContactGuidance,
  getPublicFacilityFacts,
  getUnsupportedAlertCopy,
  saturdayBookingExample
} from "@/lib/course-profiles/presentation";
import { getPublishedCourseProfile, getRelatedSupportedCourses } from "@/lib/course-profiles/service";
import { getCourseLocalGuide, getCourseRegion } from "@/lib/course-profiles/locations";
import { coursePageModifiedAt, getCoursePreview, getPublishedWindow, getRoundTip } from "@/lib/course-profiles/round-tips";
import { absoluteUrl, buildPageMetadata } from "@/lib/seo";
import {
  buildCoursePriceEstimate,
  buildObservedBookableHoleSummary,
  getHeadlineBookableHoleCount,
  getHeadlineCoursePrice,
  type CoursePriceRange
} from "@/lib/pricing/course-prices";

type PageProps = { params: Promise<{ slug: string }> };

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const result = await getPublishedCourseProfile(slug);
  if (!result) return {};
  const { course, canonicalSlug } = result.profile;
  const place = [course.city, course.stateCode].filter(Boolean).join(", ");
  const supported = course.automationEligibility === "ALLOWED";
  const tip = getCoursePreview(canonicalSlug, supported);
  const direct = getInPersonOrContactGuidance(course);
  const days = course.bookingWindowDaysAhead;
  const windowHint = days && days > 0
    ? `Public tee times open up to ${days} ${days === 1 ? "day" : "days"} ahead.`
    : "Check the official tee sheet for your group.";
  const where = place ? ` in ${place}` : "";
  return buildPageMetadata({
    title: tip?.title ?? (supported
      ? `${course.name} Tee Times${where}`
      : `${getCourseGuideTitle(course.name)}${where}`),
    description: tip?.description ?? (supported
      ? `${windowHint} Get a free email when a time opens at ${course.name}${where}. Book directly with the course.`
      : `Planning a round at ${course.name}${where}? ${direct?.copy ?? "Check public access and how to arrange your round directly with the course."}`),
    path: `/courses/${canonicalSlug}`
  });
}

export default async function CourseProfilePage({ params }: PageProps) {
  const { slug } = await params;
  const result = await getPublishedCourseProfile(slug);
  if (!result) notFound();
  if (result.redirectSlug) permanentRedirect(`/courses/${result.redirectSlug}`);

  const { profile } = result;
  const { course } = profile;
  const [related, history, stateHub, localHub] = await Promise.all([
    getRelatedSupportedCourses(course),
    getCourseHistory(course),
    getCourseRegion(course.stateCode),
    getCourseLocalGuide(course)
  ]);
  const trail = [
    { name: "Home", path: "/" as const },
    { name: "Public courses", path: "/courses" as const },
    ...(stateHub ? [stateHub] : []),
    ...(localHub ? [{ name: localHub.shortName, path: localHub.path }] : [])
  ];
  const supported = course.automationEligibility === "ALLOWED";
  const tip = getRoundTip(profile.canonicalSlug);
  const preview = getCoursePreview(profile.canonicalSlug, supported);
  const heading = supported ? `${course.name} tee time alerts` : getCourseGuideTitle(course.name);
  const path = `/courses/${profile.canonicalSlug}`;
  const location = [course.city, course.stateCode].filter(Boolean).join(", ");
  const verifiedLabel = formatDate(profile.profileVerifiedAt);
  const directVisit = getInPersonOrContactGuidance(course);
  const rule = directVisit ? undefined : getPublishedWindow(
    profile.canonicalSlug, course.bookingWindowCheckedAt, course.bookingWindowObservedAt
  );
  const publicBooking = rule ? {
    ...course,
    bookingWindowDaysAhead: rule.days,
    bookingReleaseTimeLocal: null,
    bookingWindowEvidenceUrl: rule.source
  } : course;
  const windowReviewed = rule?.reviewed ?? course.bookingWindowCheckedAt ?? course.bookingWindowObservedAt;
  const bookingWindow = directVisit ?? getBookingWindowPresentation(publicBooking);
  const bookingUrl = directVisit ? null : course.detectedBookingUrl;
  const unavailableCopy = supported ? null : getUnsupportedAlertCopy(
    course.automationReason, course.bookingAccessMode, course.bookingMethod
  );
  const courseType = formatCourseType(profile.courseType);
  const publicNotableFacts = getPublicFacilityFacts(profile.notableFacts);
  const saturday = saturdayBookingExample(publicBooking);
  const alertFaqs: { question: string; answer: string; source?: string }[] = [
    ...(tip ? [{ question: tip.question, answer: tip.answer, source: tip.source }] : []),
    ...(tip?.followUp ? [tip.followUp] : []),
    ...(profile.accessSummary?.trim() ? [{
      question: `Who can play at ${course.name}?`,
      answer: profile.accessSummary
    }] : []),
    {
      question: supported
        ? `How do tee time alerts for ${course.name} work?`
        : `Can I get tee time alerts for ${course.name}?`,
      answer: supported
        ? `Choose ${course.name}, a future date, your preferred time window, and group size. Tee Time Spot checks public, signed-out availability and emails you when a matching opening appears.`
        : `No. ${unavailableCopy}`
    },
    {
      question: `Does Tee Time Spot book ${course.name} for me?`,
      answer: supported
        ? "No. Tee Time Spot sends an alert with the official booking link. You confirm current availability and complete the booking directly with the course."
        : "No. Tee Time Spot does not book or hold tee times. You arrange your round directly with the course."
    },
    directVisit ? {
      question: `How can I play at ${course.name}?`,
      answer: directVisit.copy
    } : {
      question: `When can I book a tee time at ${course.name}?`,
      answer: saturday
        ? saturday
        : `We haven’t confirmed how far ahead ${course.name} releases public tee times. ${bookingWindow.copy}`
    }
  ];
  const bookingEvidence = {
    bookingFacts: course.bookingFacts,
    probes: [],
    matches: []
  };
  const priceEstimate = buildCoursePriceEstimate(bookingEvidence);
  const observedHoles = buildObservedBookableHoleSummary(bookingEvidence);
  const physicalHoleCount = getHeadlineBookableHoleCount(course.layoutHoleCounts);
  const bookableHoleCount =
    physicalHoleCount ?? getHeadlineBookableHoleCount(observedHoles.holeCounts);
  const headlinePrice = getHeadlineCoursePrice(
    priceEstimate,
    bookableHoleCount ? [bookableHoleCount] : []
  );
  if (headlinePrice) {
    const observed = formatDateValue(headlinePrice.range.observedAt ?? priceEstimate?.observedAt);
    alertFaqs.push({
      question: `How much does it cost to play ${headlinePrice.holes} holes at ${course.name}?`,
      answer: `We saw ${headlinePrice.holes}-hole rates of ${formatCoursePriceRange(headlinePrice.range)} on ${observed}. Check the current price for your start time and whether it includes a cart.`
    });
  }
  const officialLinks = [...new Map(
    [
      course.website ? { href: course.website, label: "Official course website" } : null,
      bookingUrl ? { href: bookingUrl, label: "Official booking page" } : null
    ]
      .filter((link): link is { href: string; label: string } => Boolean(link))
      .map((link) => [link.href, link])
  ).values()];
  const selectedCourse = {
    courseId: course.id,
    googlePlaceId: course.googlePlaceId ?? course.id,
    name: course.name,
    address: course.address ?? undefined,
    city: course.city ?? undefined,
    stateCode: course.stateCode ?? undefined,
    stateName: course.stateName ?? undefined,
    county: course.county ?? undefined,
    countryCode: course.countryCode ?? undefined,
    latitude: course.latitude,
    longitude: course.longitude,
    timeZone: course.timeZone,
    rating: course.rating ?? undefined,
    ratingObservedAt: course.ratingObservedAt?.toISOString(),
    par: course.par ?? undefined,
    parEvidenceUrl: course.parEvidenceUrl ?? undefined,
    parVerifiedAt: course.parVerifiedAt?.toISOString(),
    layoutHoleCounts: course.layoutHoleCounts.filter(
      (holes): holes is 9 | 18 => holes === 9 || holes === 18
    ),
    layoutHolesStatus: course.layoutHolesVerifiedAt ? "VERIFIED" as const : "UNVERIFIED" as const,
    layoutHolesEvidenceUrl: course.layoutHolesEvidenceUrl ?? undefined,
    layoutHolesVerifiedAt: course.layoutHolesVerifiedAt?.toISOString(),
    priceEstimate,
    bookableHoleCounts: observedHoles.holeCounts,
    bookableHoleCountsObservedAt: observedHoles.observedAt,
    website: course.website ?? undefined,
    profileUrl: path
  };

  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "GolfCourse",
        "@id": `${absoluteUrl(path)}#course`,
        name: course.name,
        description: profile.overview,
        url: absoluteUrl(path),
        publicAccess: course.isPublic,
        address: {
          "@type": "PostalAddress",
          streetAddress: course.address,
          addressLocality: course.city,
          addressRegion: course.stateCode,
          addressCountry: course.countryCode
        },
        geo: { "@type": "GeoCoordinates", latitude: course.latitude, longitude: course.longitude },
        telephone: course.phone,
        sameAs: [course.website, course.detectedBookingUrl].filter(Boolean)
      },
      {
        "@type": "WebPage",
        "@id": `${absoluteUrl(path)}#webpage`,
        url: absoluteUrl(path),
        name: heading,
        description: profile.overview,
        datePublished: profile.publishedAt?.toISOString(),
        dateModified: coursePageModifiedAt(profile.canonicalSlug, profile.updatedAt).toISOString(),
        mainEntity: { "@id": `${absoluteUrl(path)}#course` },
        breadcrumb: { "@id": `${absoluteUrl(path)}#breadcrumbs` }
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${absoluteUrl(path)}#breadcrumbs`,
        itemListElement: [...trail, { name: course.name, path }].map((crumb, index) => ({
          "@type": "ListItem", position: index + 1, name: crumb.name, item: absoluteUrl(crumb.path)
        }))
      },
      {
        "@type": "FAQPage",
        "@id": `${absoluteUrl(path)}#faqs`,
        mainEntity: alertFaqs.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: faq.answer
          }
        }))
      }
    ]
  };

  return (
    <main className="knowledge-page">
      <KnowledgePageTracker kind="course" slug={profile.canonicalSlug} />
      <StructuredData data={structuredData} />
      <section className="knowledge-hero course-hero">
        <div className="knowledge-hero-inner">
          <nav aria-label="Breadcrumb" className="knowledge-breadcrumbs">
            {trail.map(crumb => (
              <Fragment key={crumb.path}><Link href={crumb.path}>{crumb.name}</Link><span aria-hidden="true">/</span></Fragment>
            ))}
            <span>{course.name}</span>
          </nav>
          <div className="knowledge-hero-copy">
            <p className="eyebrow">{supported ? "Public golf tee time alerts" : "Course guide only · Alerts unavailable"}</p>
            <h1>{heading}</h1>
            <p className="knowledge-location"><MapPin aria-hidden="true" size={17} />{location}</p>
            <p className="knowledge-lede">{preview ? preview.description : supported
              ? `Get a free email when a public tee time matches your date, time window, and group size. You book directly with ${course.name}.`
              : profile.accessSummary}</p>
            <div className="knowledge-pills">
              {profile.courseType && profile.courseType !== "OTHER_PUBLIC" ? <span>{courseType}</span> : null}
              <span>{course.isPublic ? "Public" : "Access restricted"}</span>
              {typeof course.rating === "number" ? (
                <span title={`Rating last observed ${formatDate(course.ratingObservedAt)}`}>
                  {course.rating.toFixed(1)} rating
                </span>
              ) : null}
              {bookableHoleCount ? (
                <span
                  title={
                    physicalHoleCount
                      ? `Physical layout verified ${formatDate(course.layoutHolesVerifiedAt)}`
                      : `Booking option last observed ${formatDateValue(observedHoles.observedAt)}`
                  }
                >
                  {bookableHoleCount}H
                </span>
              ) : null}
              {headlinePrice ? (
                <span
                  title={`Official ${headlinePrice.holes}-hole rates last observed ${formatDateValue(headlinePrice.range.observedAt ?? priceEstimate?.observedAt)}`}
                >
                  {formatCoursePriceRange(headlinePrice.range)}
                </span>
              ) : null}
            </div>
            <CourseProfileActions slug={profile.canonicalSlug} supported={supported} selectedCourse={selectedCourse} website={course.website} bookingUrl={bookingUrl} showAlert={false} />
          </div>
        </div>
      </section>

      <div className="knowledge-layout">
        <article className="knowledge-article">
          <section>
            <p className="knowledge-kicker">Course overview</p>
            <h2>About {course.name}</h2>
            <p>{profile.overview}</p>
            <p>{profile.courseCharacter}</p>
            <SourceRefs sources={profile.sources} claims={["access", "overview", "course_character", "course_type"]} />
          </section>

          {publicNotableFacts.length > 0 ? <section>
            <p className="knowledge-kicker">At the facility</p>
            <h2>Facility highlights</h2>
            <ul className="knowledge-facts">{publicNotableFacts.map((fact) => <li key={fact}><CheckCircle2 aria-hidden="true" size={18} />{fact}</li>)}</ul>
            <SourceRefs sources={profile.sources} claims={profile.notableFacts.map((_, index) => `notable_fact_${index}`)} />
          </section> : null}

          <section>
            <p className="knowledge-kicker">{directVisit ? "Plan your visit" : "Tee time booking"}</p>
            <h2>{directVisit ? "Playing" : "Booking"} at {course.name}</h2>
            <div className="knowledge-callout"><CalendarClock aria-hidden="true" size={24} /><div><strong>{bookingWindow.title}</strong><p>{bookingWindow.copy}</p>{bookingWindow.sourceUrl && bookingWindow.sourceLabel ? <a href={bookingWindow.sourceUrl} rel="noreferrer" target="_blank">{bookingWindow.sourceLabel} <ExternalLink aria-hidden="true" size={14} /></a> : null}</div></div>
            {windowReviewed ? (
              <p className="knowledge-date">Booking details reviewed {formatDate(windowReviewed)}.</p>
            ) : null}
          </section>

          <section>
            <p className="knowledge-kicker">Tee Time Spot alerts</p>
            <h2>Tee time alerts for {course.name}</h2>
            <p>{supported ? "Get notified when a public tee time matches your date, time, group size, and course preference." : unavailableCopy}</p>
            <p className="knowledge-date">Alert coverage reviewed {formatDate(course.intelligenceVerifiedAt ?? profile.profileVerifiedAt)}.</p>
            {supported ? <CourseProfileActions slug={profile.canonicalSlug} supported selectedCourse={selectedCourse} website={null} bookingUrl={null} /> : <Link className="button button-primary knowledge-inline-action" href="/search">Browse courses with alerts <ArrowRight size={16} /></Link>}
            {supported ? (
              <div className="knowledge-boundary">
                <Bell aria-hidden="true" size={22} />
                <div><strong>You book directly with the course.</strong><p>Tee Time Spot sends you to the official booking page. It does not reserve or book the tee time.</p></div>
              </div>
            ) : null}
          </section>

          {!directVisit || history.status === "ready" ? <CourseHistorySection history={history} /> : null}

          <section>
            <p className="knowledge-kicker">Common questions</p>
            <h2>{course.name} {supported ? "tee time alert FAQs" : "FAQs"}</h2>
            <div className="knowledge-faq-list">
              {alertFaqs.map((faq) => (
                <div key={faq.question}>
                  <h3>{faq.question}</h3>
                  <p>{faq.answer}</p>
                  {faq.source && (
                    <a href={faq.source} target="_blank" rel="noreferrer">
                      See official course details <ExternalLink aria-hidden="true" size={14} />
                    </a>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="knowledge-references">
            <p className="knowledge-kicker">Course information</p>
            <h2>References</h2>
            <ul className="knowledge-reference-list">{profile.sources.map((source) => <li key={source.id}><a href={source.url} rel="noreferrer" target="_blank">{source.title}<ExternalLink aria-hidden="true" size={13} /></a><span>{source.publisher}</span></li>)}</ul>
            <p className="knowledge-date">Course information reviewed {verifiedLabel}.</p>
          </section>
        </article>

        <aside className="knowledge-aside">
          <h2>At a glance</h2>
          <dl><div><dt>Location</dt><dd>{location}</dd></div><div><dt>Access</dt><dd>{course.isPublic ? "Public" : "Restricted"}</dd></div><div><dt>Course type</dt><dd>{courseType}</dd></div>{typeof course.rating === "number" ? <div><dt>Rating</dt><dd>{course.rating.toFixed(1)} <small>last observed {formatDate(course.ratingObservedAt)}</small></dd></div> : null}{bookableHoleCount ? <div><dt>{physicalHoleCount ? "Physical layout" : "Booking options"}</dt><dd>{bookableHoleCount} holes</dd></div> : null}{headlinePrice ? <div><dt>Last observed rate</dt><dd>{formatCoursePriceRange(headlinePrice.range)} <small>{formatDateValue(headlinePrice.range.observedAt ?? priceEstimate?.observedAt)}</small></dd></div> : null}<div><dt>Tee time alerts</dt><dd>{supported ? "Available" : "Not currently available"}</dd></div></dl>
          <div className="knowledge-aside-links">{officialLinks.map((link) => <a href={link.href} key={link.href} rel="noreferrer" target="_blank">{link.label}<ArrowRight aria-hidden="true" size={14} /></a>)}</div>
        </aside>
      </div>

      {related.length > 0 ? <section className="knowledge-related"><div><p className="knowledge-kicker">Nearby coverage</p><h2>Other public courses with alerts nearby</h2></div><div className="knowledge-related-list">{related.map((item) => <Link href={`/courses/${item.profile?.canonicalSlug}`} key={item.id}><span>{item.city}, {item.stateCode}</span><strong>{item.name}</strong><small>{Math.round(item.distanceMiles)} miles away</small><ArrowRight aria-hidden="true" size={17} /></Link>)}</div></section> : null}

      <section className="knowledge-final-cta"><div><p className="eyebrow">Ready when an opening appears</p><h2>{supported ? `Get alerts for ${course.name}` : "Build an alert around nearby public courses"}</h2><p>Choose the courses and time window you can actually play. Tee Time Spot will email the official link when a matching opening appears.</p></div>{supported ? <CourseProfileActions slug={profile.canonicalSlug} supported selectedCourse={selectedCourse} website={null} bookingUrl={null} /> : <Link className="button button-primary" href="/search">Browse courses with alerts <ArrowRight size={16} /></Link>}</section>
    </main>
  );
}

function SourceRefs({ sources, claims }: { sources: Array<{ id: string; url: string; title: string; claimKeys: string[] }>; claims: string[] }) {
  const matching = sources.filter((source) => source.claimKeys.some((claim) => claims.includes(claim)));
  return matching.length > 0 ? <p className="knowledge-source-refs">Course details: {matching.map((source, index) => <span key={source.id}>{index > 0 ? ", " : ""}<a href={source.url} rel="noreferrer" target="_blank">{source.title}</a></span>)}</p> : null;
}

function formatCourseType(value: string | null) {
  return value ? value.toLowerCase().split("_").map((word) => `${word[0]?.toUpperCase()}${word.slice(1)}`).join(" ") : "Public golf course";
}

function formatDate(value: Date | null) {
  return value ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(value) : "not yet verified";
}

function formatDateValue(value: string | undefined) {
  if (!value) return "an earlier check";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "an earlier check" : formatDate(date);
}

function formatCoursePriceRange(range: CoursePriceRange) {
  const format = (value: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: value % 100 === 0 ? 0 : 2
    }).format(value / 100);
  const minimum = format(range.minPriceCents);
  const maximum = format(range.maxPriceCents);
  return minimum === maximum ? minimum : `${minimum}–${maximum}`;
}
