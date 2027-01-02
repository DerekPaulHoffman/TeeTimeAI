// @vitest-environment node
import { describe, expect, it } from "vitest";
import { confirmedCpsLink, discoveredCpsCalendar } from "./outdoor-cps-link";

const website = "https://www.minneapolisparks.org/golf/courses/hiawatha_golf_club/";
const root = "https://minneapolishiawatha.cps.golf/";
const search = root + "onlineresweb/search-teetime";
const fullDay = "?TeeOffTimeMin=0&TeeOffTimeMax=23.999722222222225";
const course = {name: "Hiawatha Golf Course", website, detectedBookingUrl: root,
  address: "4553 Longfellow Ave, Minneapolis, MN 55407, USA"};
const heading = "<h1 class='page-heading'>Hiawatha Golf Club</h1>";
const location = "<address>4553 Longfellow Ave.<br>Minneapolis, MN 55407</address>";
const button = (url: string, label = "Book a Tee Time") => '<a href="' + url + '">' + label + "</a>";
const control = button(search + fullDay.replace("&", "&amp;"));
function page(link = control, title = heading, address = location) {
  return {finalUrl: website, html: "<title>Hiawatha Golf Club - Minneapolis Park & Recreation Board</title>" +
    "<nav>Private Trees</nav>" + title + address + " Get Directions Subscribe to Email Updates" +
    "<h2>Tee Times</h2>" + link + "<h2>Waitlist</h2><h2>Minneapolis Golf Gift Cards</h2>" +
    button("https://sc.cps.golf/shop/Products/Productlist/GiftCards/1", "Minneapolis golf gift cards")};
}

describe("Official public calendar for a detached course", () => {
  it("derives a new reader destination only from one unambiguous named public search", () => {
    const missing={...course, detectedBookingUrl:null};
    for(const cpsUrl of [search,search+fullDay,search+"?TeeOffTimeMin=0&TeeOffTimeMax=23"]) {
      expect(discoveredCpsCalendar(missing,page(button(cpsUrl.replace("&","&amp;")))))
        .toEqual({url:root,cpsUrl,family:"CPS"});
    }
    expect(discoveredCpsCalendar(course,page())).toBeNull();
    for(const invalid of [page(button(root)),page(control,heading,""),page(control,"<h1>Other Golf Club</h1>"),
      page(control+button(search)),page(control+button("https://other.cps.golf/")),
      page(button(search+fullDay+"&course=1")),page("<div hidden>"+control+"</div>"),
      page(control+" Golf course is closed for the season."),page(control+" Members only"),
      page(button(search.replace(".golf/",".golf:443/"))),{...page(),finalUrl:website+"other"}])
      expect(discoveredCpsCalendar(missing,invalid)).toBeNull();
  });

  it("checks the full public course page and ignores an unrelated gift shop", () => {
    expect(confirmedCpsLink(course, page())).toBe(true);
    for (const link of [button(root), button(search), button(search + "?TeeOffTimeMin=0&TeeOffTimeMax=23"),
      button(search + fullDay, "Reserve a Tee Time")])
      expect(confirmedCpsLink(course, page(link))).toBe(true);
  });

  it("accepts only the same saved HTTPS tenant when a course omits the root slash", () => {
    const bare = root.slice(0, -1);
    const link = button(bare);
    expect(confirmedCpsLink(course, page(link))).toBe(true);
    expect(confirmedCpsLink(course, page(link + button(root)), root)).toBe(true);
    expect(confirmedCpsLink(course, page(link), search)).toBe(false);
    expect(discoveredCpsCalendar({...course, detectedBookingUrl:null}, page(link))).toBeNull();
    expect(confirmedCpsLink({...course, detectedBookingUrl:bare}, page(link))).toBe(false);
    for (const href of [bare + ":443", bare + "?", bare + "#", bare + " ", bare + "/./", bare + "//",
      bare.replace("https:", "http:"), bare.replace("https://", "https://user@"), "https://other.cps.golf"])
      expect(confirmedCpsLink(course, page(button(href))), href).toBe(false);
    for (const invalid of [link + button(search), link + button("https://other.cps.golf"),
      `<div hidden>${link}</div>`, link.replace("<a ", "<a disabled "), link + " Members only"])
      expect(confirmedCpsLink(course, page(invalid))).toBe(false);
  });

  it("supports other exact course identities and public tenants without inventing a link", () => {
    const other = {name: "North Hill Golf Club", website: "https://example.org/courses/north/",
      address: "219 Main St, East Haven, CT 06512", detectedBookingUrl: "https://north-hill.cps.golf/"};
    const html = "<h1>North Hill Golf Course</h1><p>219 Main St. East Haven, CT 06512</p>";
    expect(confirmedCpsLink(other, {html: html + button(other.detectedBookingUrl), finalUrl: other.website})).toBe(true);
    expect(confirmedCpsLink(other, {html, finalUrl: other.website})).toBe(false);
  });

  it("recognizes Meadowbrook's full Road suffix only at the end of the stored street", () => {
    const meadowbrook = {
      name: "Meadowbrook Golf Course",
      address: "201 Meadowbrook Rd, Hopkins, MN 55343, USA",
      website: "https://www.minneapolisparks.org/golf/courses/meadowbrook_golf_club/",
      detectedBookingUrl: "https://minneapolismeadowbrook.cps.golf/",
    };
    const street = "201 Meadowbrook Road Hopkins, MN 55343";
    const link = button(meadowbrook.detectedBookingUrl);
    const official = (address = street, booking = link, name = "Meadowbrook Golf Club") => ({
      finalUrl: meadowbrook.website, html: `<h1>${name}</h1><address>${address}</address>${booking}`,
    });
    expect(confirmedCpsLink(meadowbrook, official())).toBe(true);
    expect(confirmedCpsLink({...meadowbrook, address: meadowbrook.address.replace(" Rd,", " Road,")},
      official(street.replace("Road", "Rd.")))).toBe(true);
    for (const address of [street.replace("201", "1201"), street.replace("Meadowbrook", "West Meadowbrook"),
      street.replace("Road", "Road N"), street.replace("Road", "Roadway"), street.replace("Road", "Drive"),
      street.replace("Hopkins", "Minneapolis"), street.replace("MN", "WI"), street.replace("55343", "553431"),
      `<span hidden>${street}</span>`])
      expect(confirmedCpsLink(meadowbrook, official(address)), address).toBe(false);
    for (const invalid of [official(street, button(root)), official(street, ""), official(street, `<div hidden>${link}</div>`),
      official(street, link, "Hiawatha Golf Club"), official(street, link + button(root))])
      expect(confirmedCpsLink(meadowbrook, invalid)).toBe(false);
    // An ordinary street or city name must not become equivalent by rewriting every "Road" token.
    const other = {...meadowbrook, address: "201 Old Road Rd, Road Lake, MN 55343, USA"};
    expect(confirmedCpsLink(other, official("201 Old Road Road Road Lake, MN 55343"))).toBe(true);
    for (const mismatch of ["201 Old Rd Road Road Lake, MN 55343", "201 Old Road Road Rd Lake, MN 55343"])
      expect(confirmedCpsLink(other, official(mismatch))).toBe(false);
  });

  it("requires the exact official URL and stored HTTPS tenant root", () => {
    for (const finalUrl of ["https://another.org/", website + "other/", website + "#booking"])
      expect(confirmedCpsLink(course, {...page(), finalUrl})).toBe(false);
    for (const bad of [website.replace("https:", "http:"), website.replace("https://", "https://user@"),
      website + "?session=x", website + "members/", website + "#", website + "../", root])
      expect(confirmedCpsLink({...course, website: bad}, {...page(), finalUrl: bad})).toBe(false);
    for (const bad of [root.replace("https:", "http:"), root + "?token=x", search, "https://else.cps.golf/", null])
      expect(confirmedCpsLink({...course, detectedBookingUrl: bad}, page())).toBe(false);
  });

  it("requires a matching visible course heading and every part of its address", () => {
    for (const title of ["", "<p>Hiawatha Golf Club</p>", "<h1>Hiawatha</h1>", "<h1>Hiawatha Golf Club East</h1>",
      "<h1>Another Golf Club</h1><h2>Hiawatha Golf Club</h2>", "<div hidden>" + heading + "</div>"])
      expect(confirmedCpsLink(course, page(control, title))).toBe(false);
    for (const address of ["", location.replace("4553", "14553"), location.replace("Longfellow", "Long"),
      location.replace("Minneapolis", "Edina"), location.replace("MN", "WI"), location.replace("55407", "554078"),
      "<span aria-hidden='true'>" + location + "</span>", "<script>" + location + "</script>"])
      expect(confirmedCpsLink(course, page(control, heading, address))).toBe(false);
    expect(confirmedCpsLink({...course, address: "Minneapolis, MN 55407, USA"}, page())).toBe(false);
  });

  it("rejects account links, fragments, alternate selectors and disguised destinations", () => {
    for (const url of [root + "onlineresweb/auth/", search + "#", search + "?session=x", search + fullDay + "&id=2",
      search + fullDay.replace("Min=0", "Min=1"), search + fullDay + "&TeeOffTimeMin=0", search + "/",
      search.replace("https://", "https://id@"), search.replace("golf/", "golf:443/"),
      search.replace("golf/", "golf/redirect/../"), search.replace("hiawatha.", "other.")])
      expect(confirmedCpsLink(course, page(button(url)))).toBe(false);
  });

  it("rejects competing destinations including hidden alternate calendars and other tenants", () => {
    for (const extra of [button(root), button("https://other.cps.golf/", "Play golf"),
      button("https://other.org/booking"), "<div hidden>" + button("https://other.cps.golf/") + "</div>",
      '<iframe src="https://other.cps.golf/onlineresweb/search-teetime"></iframe>'])
      expect(confirmedCpsLink(course, page(control + extra))).toBe(false);
  });

  it("defers on an explicit winter closure or reservation pause", () => {
    for (const message of ["Course is closed for the season", "Golf club closed for winter", "Tee times are paused"])
      expect(confirmedCpsLink(course, page("<p>" + message + "</p>" + control))).toBe(false);
    expect(confirmedCpsLink(course, page("<p>No times today</p>" + control))).toBe(true);
    expect(confirmedCpsLink(course, page("<p>Restrooms at Regional Park facilities are closed for the season</p>" + control))).toBe(true);
  });

  it("rejects unavailable, hidden, private and script-controlled booking links", () => {
    for (const link of ["", button(root, "Gift cards"), button(root, "Members Only Tee Times"),
      "<h2>Members only</h2>" + control, "Sign in to book " + control, "<details>" + control + "</details>",
      "<section inert>" + control + "</section>", "<div class='sr-only'>" + control + "</div>",
      ...["hidden", "aria-disabled='true'", "style='display:none'", "onclick='change()'", "download",
        "title='Private booking'", "aria-label='Member Tee Times'"].map(a => control.replace("<a ", "<a " + a + " "))])
      expect(confirmedCpsLink(course, page(link))).toBe(false);
  });
});
