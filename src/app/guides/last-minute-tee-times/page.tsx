import Link from "next/link";
import { EditorialCta, EditorialPage, EditorialSection } from "@/components/editorial-page";
import { buildPageMetadata, buildPageStructuredData } from "@/lib/seo";

const title = "Last-Minute Tee Times for Singles and Groups";
const path = "/guides/last-minute-tee-times";
const description = "Need a tee time today? Check the official course calendar for your group. Playing tomorrow? Set a free alert for cancellations at up to five courses.";
export const metadata = buildPageMetadata({ title, description, path, type: "article" });
const structuredData = buildPageStructuredData({
  name: title, description, path, type: "Article",
  datePublished: "2026-12-16", dateModified: "2026-12-23",
  breadcrumbs: [{ name: "Home", path: "/" }, { name: "Guides", path: "/guides" }, { name: title, path }]
});

export default function LastMinuteGuide() {
  return (
    <EditorialPage
      eyebrow="Last-minute golf"
      title={title}
      intro="Need a tee time today? Search the course’s official calendar for your exact group size, then call the golf shop about walk-ups if the calendar looks full."
      summary="For tomorrow or later, choose up to five courses and set a free email alert. When an opening fits your group, follow the link and book directly with the course."
      updated="December 23, 2026"
      breadcrumbs={[{ href: "/", label: "Home" }, { href: "/guides", label: "Guides" }]}
      toc={[
        { id: "today", label: "Playing today" },
        { id: "saturday", label: "Saturday morning" },
        { id: "singles", label: "Playing solo" },
        { id: "group", label: "Finding four spots" },
        { id: "backup", label: "Choosing a backup" }
      ]}
      structuredData={structuredData}
    >
      <EditorialSection id="today" eyebrow="Same-day golf" title="What if you want to play today?">
        <p>
          Go straight to the <Link href="/courses">course directory</Link> and open the official booking page.
          Outdoor alerts start with a future date. For today, check the live calendar or call the golf shop
          to ask whether it accepts walk-ups or keeps a standby list.
        </p>
        <p>
          Work backward from the first tee. If you can leave at 2 p.m., need 25 minutes to drive
          and want 20 minutes to check in and warm up, skip anything earlier than 2:45.
          If daylight is tight, ask whether the course sells nine holes at that hour.
        </p>
      </EditorialSection>
      <EditorialSection id="saturday" eyebrow="Weekend plan" title="How do you find a Saturday morning tee time?">
        <p>
          Suppose two of you want to play between 8 and 10 a.m. tomorrow. Check the course calendar
          for two players first. If it’s full, rank up to five public courses within driving distance,
          choose Saturday and set that two-hour window. Decide now who will book if an email arrives.
        </p>
        <p>
          Look up each course’s <Link href="/guides/tee-time-cancellation-alerts">cancellation rules</Link>.
          A deadline gives you a reason to check again, but players can cancel earlier or later.
          For next weekend, use the <Link href="/guides/public-golf-booking-windows">release calendar example</Link>
          {" "}to plan your first attempt.
        </p>
      </EditorialSection>
      <EditorialSection id="singles" eyebrow="One golfer" title="How do you find a tee time for one player?">
        <p>
          Select one player before comparing times. A partly filled group may have room for you even
          when there’s no empty start. If the site only offers twosomes, call and ask whether the shop
          can pair you with a group. Confirm any pairing rules before you head out.
        </p>
        <p>
          Keep your alert set to one. A two-player minimum can mean you’d have to pay for an extra spot.
          Check the player count again on the official page before booking.
        </p>
      </EditorialSection>
      <EditorialSection id="group" eyebrow="Four golfers" title="What if a sold-out course only shows two spots?">
        <p>
          An 8:10 opening for two and an 8:20 opening for two won’t put four golfers together.
          If you want to play as a foursome, keep the group size at four and widen the time range instead.
          If everyone agrees to split up, confirm both starts with the course before committing.
        </p>
      </EditorialSection>
      <EditorialSection id="backup" eyebrow="Nearby options" title="Pick a backup you would still enjoy.">
        <p>
          Around <Link href="/locations/connecticut/hartford-county">Hartford</Link>, compare a start near
          home with one across the river. In <Link href="/locations/florida">Florida</Link>, choose courses
          near your hotel. A later opening farther away may still mean leaving earlier.
        </p>
        <p>
          Check the cancellation fee on any existing reservation before switching. When a match arrives,
          open the official link and verify the date, course, price and group size. Only the course can
          confirm your booking. Stop the alert once your plans are set.
        </p>
        <EditorialCta title="Watch for a tee time that fits your plans." />
      </EditorialSection>
    </EditorialPage>
  );
}
