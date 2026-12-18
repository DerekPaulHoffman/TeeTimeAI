import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchTeeItUpSlots,
  fetchTeeItUpTeeSheet,
  isTeeItUpMetadata
} from "./teeitup";

describe("TeeItUp adapter", () => {
  describe("verified public directory for a shared booking site", () => {
    const courseId = "54f14ba50c8ad60378b01375";
    const facility = { id: 935, name: "El Dorado Park Golf Course", courseId, timeZone: "America/Los_Angeles" };
    const origin = "https://american-golf-long-beach-public.book.teeitup.com";
    const metadata = {
      aliases: ["american-golf-long-beach-public"], bookingBaseUrl: origin + "/?course=935", facilityIds: [935],
      publicDirectory: { alias: "american-golf-long-beach", courseId },
    };
    const input = { metadata, date: new Date("2026-12-19T00:00:00Z"), players: 2,
      courseId: "selected", timeZone: facility.timeZone };
    it("uses only the observed directory and keeps the exact public booking link", async () => {
      const read = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([facility,
        { ...facility, id: 1202, courseId: "other", name: "Heartwell Golf Course" }]))
        .mockResolvedValueOnce(Response.json([{ courseId, teetimes: [
          { courseId, teetime: "2026-12-19T21:50:00Z", rates: [{ allowedPlayers: [2, 3, 4], holes: 18 }] },
        ] }]));
      const result = await fetchTeeItUpTeeSheet(input, read);
      expect(read.mock.calls.map(([url]) => String(url))).toEqual([
        "https://phx-api-be-east-1b.kenna.io/alias/american-golf-long-beach/facilities",
        "https://phx-api-be-east-1b.kenna.io/v2/tee-times?date=2026-12-19&facilityIds=935&returnPromotedRates=true",
      ]);
      for (const [, init] of read.mock.calls) expect(init?.headers).toMatchObject({ origin, "x-be-alias": metadata.publicDirectory.alias });
      expect(result.slots).toMatchObject([{ startsAt: "2026-12-19T13:50", bookingUrl: metadata.bookingBaseUrl + "&date=2026-12-19" }]);
    });
    it("never falls back to a different source or accepts unrelated routing data", async () => {
      for (const changes of [{ publicDirectory: { alias: "another", courseId } },
        { publicDirectory: { alias: metadata.publicDirectory.alias, courseId: "" } },
        { facilityIds: undefined, bookingBaseUrl: origin + "/" }, { facilityIds: [1202] }]) {
        expect(isTeeItUpMetadata({ ...metadata, ...changes })).toBe(false);
      }
      const read = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 }));
      await expect(fetchTeeItUpTeeSheet(input, read, "unrelated")).rejects.toThrow(/conflicts/);
      expect(read).not.toHaveBeenCalled();
      await expect(fetchTeeItUpTeeSheet(input, read)).rejects.toThrow(/404/);
      expect(read).toHaveBeenCalledTimes(1);
    });
    it("stops before reading times if the facility mapping changes", async () => {
      for (const directory of [[{ ...facility, courseId: "different" }], [{ ...facility, timeZone: "America/New_York" }],
        [facility, { ...facility, id: 937 }], [{ ...facility, id: 1202 }]]) {
        const read = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(directory));
        await expect(fetchTeeItUpTeeSheet(input, read)).rejects.toThrow(/selected/);
        expect(read).toHaveBeenCalledTimes(1);
      }
    });
  });

  it.each([
    { stamp: "2026-11-20T14:15:00Z", course: "desert-springs", allowed: [1, 2], status: "OPEN" },
    { stamp: "2026-11-21T14:15:00Z", course: "desert-springs", allowed: [1, 2], status: "UNKNOWN" },
    { stamp: "2026-11-20T14:15:00Z", course: "unselected-course", allowed: [1, 2], status: "UNKNOWN" },
    { stamp: "2026-11-20T14:15:00Z", course: "desert-springs", allowed: [], status: "UNKNOWN" }
  ])("classifies a loaded but non-matching party only with bound public date evidence: $status", async ({ stamp, course, allowed, status }) => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([
      { id: 164, courseId: "desert-springs", name: "Desert Springs", timeZone: "America/Phoenix" }
    ])).mockResolvedValueOnce(Response.json([{ courseId: "desert-springs", teetimes: [
      { courseId: course, teetime: stamp, rates: [{ allowedPlayers: allowed, holes: 18, greenFeeCart: 10000 }] }
    ] }]));
    const readSheet = fetchTeeItUpTeeSheet({ courseId: "venue", date: new Date("2026-11-20T00:00:00Z"),
      players: 3, timeZone: "America/Phoenix", metadata: { aliases: ["desert-springs-golf-course"],
        bookingBaseUrl: "https://desert-springs-golf-course.book.teeitup.com/?course=164", facilityIds: [164] } }, read);
    if (course === "unselected-course") {
      await expect(readSheet).rejects.toThrow(/outside the selected facility set/u);
    } else {
      await expect(readSheet).resolves.toMatchObject({ slots: [], targetDateStatus: status });
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it.each(["/", "/teetimes", "/teetimes/"])("uses the exact observed V2 origin for public reads at %s", async path => {
    const origin = "https://public.book-v2.teeitup.golf", base = `${origin}${path}?course=11`;
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([{ id: 11, courseId: "public-course", timeZone: "America/New_York" }]))
      .mockResolvedValueOnce(Response.json([{ teetimes: [{ courseId: "public-course", teetime: "2030-10-22T15:00:00Z", rates: [{ allowedPlayers: [2, 4], holes: 9 }] }] }]));
    const result = await fetchTeeItUpTeeSheet({ courseId: "course", date: new Date("2030-10-22T00:00:00Z"), players: 2,
      metadata: { aliases: ["public"], bookingBaseUrl: base, facilityIds: [11] } }, read);
    expect(read.mock.calls.map(([url]) => String(url))).toEqual(["https://phx-api-be-east-1b.kenna.io/alias/public/facilities",
      "https://phx-api-be-east-1b.kenna.io/v2/tee-times?date=2030-10-22&facilityIds=11&returnPromotedRates=true"]);
    for (const [, init] of read.mock.calls) expect(init?.headers).toMatchObject({ origin, referer: `${origin}/`, "x-be-alias": "public" });
    expect(result.slots[0]).toMatchObject({ sourceId: "teeitup-11-public-course-2030-10-22T15:00:00Z", bookingUrl: `${base}&date=2030-10-22`, holes: 9 });
    expect(isTeeItUpMetadata({ aliases: ["public", "other"], bookingBaseUrl: `${origin}/` })).toBe(false);
  });

  it("requires exact player-count membership and ignores missing or malformed player lists", async () => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([{ id: 123, courseId: "public-course", timeZone: "America/New_York" }]))
      .mockResolvedValueOnce(Response.json([{ teetimes: [
        { courseId: "public-course", teetime: "2030-10-22T15:00:00Z", rates: [{ allowedPlayers: [3, 4], holes: 18 }] },
        { courseId: "public-course", teetime: "2030-10-22T15:10:00Z", rates: [{ allowedPlayers: [1, 3], holes: 18 }] },
        { courseId: "public-course", teetime: "2030-10-22T15:20:00Z", rates: [{}, { allowedPlayers: [] }, { allowedPlayers: "1234" }] },
        { courseId: "public-course", teetime: "2030-10-22T15:30:00Z", rates: [{ allowedPlayers: [2, 4], holes: 9 }, { allowedPlayers: [3, 4], holes: 18 }] },
      ] }]));
    const result = await fetchTeeItUpTeeSheet({ courseId: "course", date: new Date("2030-10-22T00:00:00Z"), players: 2,
      metadata: { aliases: ["public"], bookingBaseUrl: "https://public.book.teeitup.com/" } }, read);
    expect(result.slots).toHaveLength(1);
    expect(result.slots[0]).toMatchObject({ startsAt: "2030-10-22T11:30", availableSpots: 4, holes: 9 });
    expect(result.targetDateStatus).toBe("UNKNOWN");
  });

  it.each([
    { payload: [{ courseId: "public-course", teetimes: [] }], status: "OPEN" },
    { payload: [{ teetimes: [] }], status: "UNKNOWN" },
    { payload: [{ courseId: "public-course" }], status: "UNKNOWN" },
    { payload: [], status: "UNKNOWN" },
  ])("requires a scoped empty day to prove availability without a populated response: $status", async ({ payload, status }) => {
    const read = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([{ id: 123, courseId: "public-course", timeZone: "America/New_York" }]))
      .mockResolvedValueOnce(Response.json(payload));
    await expect(fetchTeeItUpTeeSheet({ courseId: "course", date: new Date("2030-10-22T00:00:00Z"), players: 2,
      metadata: { aliases: ["public"], bookingBaseUrl: "https://public.book.teeitup.com/" } }, read))
      .resolves.toMatchObject({ slots: [], targetDateStatus: status });
  });

  it("discovers facilities for aliases and normalizes available tee times", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            id: 13427,
            courseId: "55c2dea0fe00b30300d44121",
            name: "Chris Bargas Golf Club at Whitney Farms",
            timeZone: "America/New_York"
          }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            teetimes: [
              {
                courseId: "55c2dea0fe00b30300d44121",
                teetime: "2026-07-10T17:50:00.000Z",
                rates: [
                  {
                    _id: -1,
                    allowedPlayers: [1, 2, 3, 4],
                    holes: 18,
                    greenFeeCart: 6700
                  }
                ]
              },
              {
                courseId: "55c2dea0fe00b30300d44121",
                teetime: "2026-07-10T18:00:00.000Z",
                rates: [
                  {
                    _id: -2,
                    allowedPlayers: [1, 2],
                    holes: 9,
                    greenFeeCart: 4200
                  }
                ]
              }
            ]
          }
        ]
      });
    vi.stubGlobal("fetch", fetchMock);

    const slots = await fetchTeeItUpSlots({
      courseId: "course-1",
      date: new Date("2026-07-10T00:00:00-04:00"),
      metadata: {
        aliases: ["whitneyfarmsgolfcourse"],
        bookingBaseUrl: "https://whitneyfarmsgolfcourse.book.teeitup.golf/"
      }
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://phx-api-be-east-1b.kenna.io/alias/whitneyfarmsgolfcourse/facilities"
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "https://phx-api-be-east-1b.kenna.io/v2/tee-times?date=2026-07-10&facilityIds=13427&returnPromotedRates=true"
    );
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: {
        origin: "https://whitneyfarmsgolfcourse.book.teeitup.golf",
        referer: "https://whitneyfarmsgolfcourse.book.teeitup.golf/"
      }
    });
    expect(slots).toMatchObject([
      {
        sourceId: "teeitup-13427-55c2dea0fe00b30300d44121-2026-07-10T17:50:00.000Z",
        startsAt: "2026-07-10T13:50",
        availableSpots: 4,
        holes: 18,
        priceCents: 6700,
        priceOptions: [{ holes: 18, priceCents: 6700 }]
      },
      {
        sourceId: "teeitup-13427-55c2dea0fe00b30300d44121-2026-07-10T18:00:00.000Z",
        startsAt: "2026-07-10T14:00",
        availableSpots: 2,
        holes: 9,
        priceCents: 4200,
        priceOptions: [{ holes: 9, priceCents: 4200 }]
      }
    ]);
  });

  it("uses public booking-page configuration when the legacy alias lookup is absent", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404
      })
      .mockResolvedValueOnce({
        ok: true,
        url: "https://windham-golf-course.book.teeitup.com/",
        text: async () =>
          '<script>self.__next_f.push([1,"{\\"alias\\":\\"windham-club\\",\\"gnFacilityIds\\":[8541],\\"name\\":\\"Windham Golf Course\\"}"])</script>'
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            teetimes: [
              {
                courseId: "windham-course",
                teetime: "2026-07-23T22:00:00.000Z",
                rates: [
                  {
                    allowedPlayers: [1],
                    holes: 18,
                    greenFeeCart: 7351
                  }
                ]
              }
            ]
          }
        ]
      });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchTeeItUpTeeSheet({
      courseId: "windham",
      date: new Date("2026-07-23T00:00:00-04:00"),
      timeZone: "America/New_York",
      metadata: {
        aliases: ["windham-golf-course"],
        bookingBaseUrl:
          "https://windham-golf-course.book.teeitup.com/"
      }
    });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://phx-api-be-east-1b.kenna.io/alias/windham-golf-course/facilities",
      "https://windham-golf-course.book.teeitup.com/",
      "https://phx-api-be-east-1b.kenna.io/v2/tee-times?date=2026-07-23&facilityIds=8541&returnPromotedRates=true"
    ]);
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      headers: {
        "x-be-alias": "windham-club",
        origin: "https://windham-golf-course.book.teeitup.com",
        referer: "https://windham-golf-course.book.teeitup.com/"
      }
    });
    expect(result).toMatchObject({
      targetDateStatus: "OPEN",
      slots: [
        {
          courseId: "windham",
          sourceId:
            "teeitup-8541-windham-course-2026-07-23T22:00:00.000Z",
          startsAt: "2026-07-23T18:00",
          availableSpots: 1,
          holes: 18,
          priceCents: 7351
        }
      ]
    });
  });

  it("fails before reading inventory when one unscoped alias exposes multiple facilities", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          id: 24680,
          courseId: "first-course",
          name: "First Golf Course",
          timeZone: "America/New_York"
        },
        {
          id: 13579,
          courseId: "second-course",
          name: "Second Golf Course",
          timeZone: "America/New_York"
        }
      ]
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchTeeItUpSlots({
        courseId: "target-course",
        date: new Date("2026-07-28T00:00:00-04:00"),
        metadata: {
          aliases: ["shared-public"],
          bookingBaseUrl: "https://shared-public.book.teeitup.com/"
        }
      })
    ).rejects.toThrow("ambiguous facility set");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    { label: "missing", facility: { courseId: "target-course" } },
    { label: "string", facility: { id: "24680", courseId: "target-course" } },
    { label: "zero", facility: { id: 0, courseId: "target-course" } },
    { label: "negative", facility: { id: -1, courseId: "target-course" } },
    { label: "decimal", facility: { id: 24.68, courseId: "target-course" } }
  ])(
    "fails before reading inventory for a $label unscoped facility id",
    async ({ facility }) => {
      const fetchMock = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => [facility]
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        fetchTeeItUpSlots({
          courseId: "target-course",
          date: new Date("2026-07-28T00:00:00-04:00"),
          metadata: {
            aliases: ["single-public"],
            bookingBaseUrl: "https://single-public.book.teeitup.com/"
          }
        })
      ).rejects.toThrow("invalid facility identifier");
      expect(fetchMock).toHaveBeenCalledOnce();
    }
  );

  it("limits a shared alias request and booking link to the selected facility", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            id: 24680,
            courseId: "rock-creek-course",
            name: "Rock Creek Park Golf",
            timeZone: "America/New_York"
          },
          {
            id: 13579,
            courseId: "sibling-course",
            name: "Sibling Golf Course",
            timeZone: "America/New_York"
          }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            teetimes: [
              {
                courseId: "rock-creek-course",
                teetime: "2026-07-28T12:00:00.000Z",
                rates: [
                  {
                    allowedPlayers: [1, 2, 3, 4],
                    holes: 9,
                    greenFeeCart: 2400
                  }
                ]
              }
            ]
          }
        ]
      });
    vi.stubGlobal("fetch", fetchMock);

    const slots = await fetchTeeItUpSlots({
      courseId: "rock-creek",
      date: new Date("2026-07-28T00:00:00-04:00"),
      metadata: {
        aliases: ["play-dc-golf-public"],
        bookingBaseUrl:
          "https://play-dc-golf-public.book.teeitup.com/?course=24680",
        facilityIds: [24680]
      }
    });

    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "https://phx-api-be-east-1b.kenna.io/v2/tee-times?date=2026-07-28&facilityIds=24680&returnPromotedRates=true"
    );
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      courseId: "rock-creek",
      sourceId:
        "teeitup-24680-rock-creek-course-2026-07-28T12:00:00.000Z",
      bookingUrl:
        "https://play-dc-golf-public.book.teeitup.com/?course=24680&date=2026-07-28",
      holes: 9,
      priceCents: 2400
    });
  });

  it("limits a shared alias to an explicitly selected multi-course facility", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          { id: 17639, courseId: "rock-creek", name: "Rock Creek" },
          { id: 17638, courseId: "langston", name: "Langston" },
          { id: 17644, courseId: "east-red", name: "East Potomac Red" },
          { id: 17645, courseId: "east-white", name: "East Potomac White" },
          { id: 17637, courseId: "east-blue", name: "East Potomac Blue" }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            teetimes: [
              {
                courseId: "east-red",
                teetime: "2026-07-28T12:00:00.000Z",
                rates: [
                  { allowedPlayers: [1, 2, 3, 4], holes: 9, greenFeeCart: 2400 }
                ]
              },
              {
                courseId: "east-blue",
                teetime: "2026-07-28T12:10:00.000Z",
                rates: [
                  { allowedPlayers: [1, 2], holes: 18, greenFeeCart: 4800 }
                ]
              }
            ]
          }
        ]
      });
    vi.stubGlobal("fetch", fetchMock);

    const slots = await fetchTeeItUpSlots({
      courseId: "east-potomac",
      date: new Date("2026-07-28T00:00:00-04:00"),
      metadata: {
        aliases: ["play-dc-golf-public"],
        bookingBaseUrl: "https://play-dc-golf-public.book.teeitup.com/",
        facilityIds: [17644, 17645, 17637]
      }
    });

    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "https://phx-api-be-east-1b.kenna.io/v2/tee-times?date=2026-07-28&facilityIds=17644%2C17645%2C17637&returnPromotedRates=true"
    );
    expect(slots).toHaveLength(2);
    expect(slots.map((slot) => slot.sourceId)).toEqual([
      "teeitup-17644-east-red-2026-07-28T12:00:00.000Z",
      "teeitup-17637-east-blue-2026-07-28T12:10:00.000Z"
    ]);
    expect(slots[0]?.bookingUrl).toBe(
      "https://play-dc-golf-public.book.teeitup.com/?date=2026-07-28"
    );
  });

  it("fails when the selected facility is absent instead of reporting an empty tee sheet", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          id: 13579,
          courseId: "sibling-course",
          name: "Sibling Golf Course",
          timeZone: "America/New_York"
        }
      ]
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchTeeItUpTeeSheet({
        courseId: "rock-creek",
        date: new Date("2026-07-28T00:00:00-04:00"),
        metadata: {
          aliases: ["play-dc-golf-public"],
          bookingBaseUrl:
            "https://play-dc-golf-public.book.teeitup.com/?course=24680",
          facilityIds: [24680]
        }
      })
    ).rejects.toThrow("did not return the selected facility");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("fails when a scoped provider response references a sibling course", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            id: 24680,
            courseId: "rock-creek-course",
            name: "Rock Creek Park Golf",
            timeZone: "America/New_York"
          },
          {
            id: 13579,
            courseId: "sibling-course",
            name: "Sibling Golf Course",
            timeZone: "America/New_York"
          }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            teetimes: [
              {
                courseId: "sibling-course",
                teetime: "2026-07-28T12:10:00.000Z",
                rates: [
                  {
                    allowedPlayers: [1, 2, 3, 4],
                    holes: 18,
                    greenFeeCart: 9000
                  }
                ]
              }
            ]
          }
        ]
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchTeeItUpSlots({
        courseId: "rock-creek",
        date: new Date("2026-07-28T00:00:00-04:00"),
        metadata: {
          aliases: ["play-dc-golf-public"],
          bookingBaseUrl:
            "https://play-dc-golf-public.book.teeitup.com/?course=24680",
          facilityIds: [24680]
        }
      })
    ).rejects.toThrow("outside the selected facility set");
  });

  it("rejects duplicate selectors and scoped metadata that is not bound to one alias", () => {
    expect(
      isTeeItUpMetadata({
        aliases: ["play-dc-golf-public"],
        bookingBaseUrl:
          "https://play-dc-golf-public.book.teeitup.com/?course=24680&course=24680",
        facilityIds: [24680]
      })
    ).toBe(false);
    expect(
      isTeeItUpMetadata({
        aliases: ["play-dc-golf-public", "play-dc-golf-senior"],
        bookingBaseUrl:
          "https://play-dc-golf-public.book.teeitup.com/?course=24680",
        facilityIds: [24680]
      })
    ).toBe(false);
    expect(
      isTeeItUpMetadata({
        aliases: ["different-alias"],
        bookingBaseUrl:
          "https://play-dc-golf-public.book.teeitup.com/?course=24680",
        facilityIds: [24680]
      })
    ).toBe(false);
  });

  it.each([
    "not-a-url",
    "http://play-dc-golf-public.book.teeitup.com/",
    "https://example.com/",
    "https://user@play-dc-golf-public.book.teeitup.com/",
    "https://play-dc-golf-public.book.teeitup.com:8443/",
    "https://play-dc-golf-public.book.teeitup.com/store/",
    "https://play-dc-golf-public.book.teeitup.com/#tee-times",
    "https://play-dc-golf-public.book.teeitup.com/?course=24680&session=unsafe"
  ])("rejects a non-canonical TeeItUp booking base URL %s", (bookingBaseUrl) => {
    expect(
      isTeeItUpMetadata({
        aliases: ["play-dc-golf-public"],
        bookingBaseUrl,
        ...(bookingBaseUrl.includes("course=24680")
          ? { facilityIds: [24680] }
          : {})
      })
    ).toBe(false);
  });

  it("keeps canonical unscoped legacy TeeItUp metadata valid", () => {
    expect(
      isTeeItUpMetadata({
        aliases: ["red-course", "black-course"],
        bookingBaseUrl: "https://red-course.book.teeitup.golf/"
      })
    ).toBe(true);
  });

  it("uses each legacy alias as the booking URL for its own slots", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            id: 111,
            courseId: "red-course-id",
            timeZone: "America/New_York"
          }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            teetimes: [
              {
                courseId: "red-course-id",
                teetime: "2026-07-12T12:00:00.000Z",
                rates: [{ allowedPlayers: [1, 2, 3, 4], holes: 18 }]
              }
            ]
          }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            id: 222,
            courseId: "black-course-id",
            timeZone: "America/New_York"
          }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            teetimes: [
              {
                courseId: "black-course-id",
                teetime: "2026-07-12T13:00:00.000Z",
                rates: [{ allowedPlayers: [1, 2], holes: 9 }]
              }
            ]
          }
        ]
      });
    vi.stubGlobal("fetch", fetchMock);

    const slots = await fetchTeeItUpSlots({
      courseId: "legacy-shared-course",
      date: new Date("2026-07-12T00:00:00-04:00"),
      metadata: {
        aliases: ["red-course", "black-course"],
        bookingBaseUrl: "https://red-course.book.teeitup.com/"
      }
    });

    expect(slots.map((slot) => slot.bookingUrl)).toEqual([
      "https://red-course.book.teeitup.com/?date=2026-07-12",
      "https://black-course.book.teeitup.com/?date=2026-07-12"
    ]);
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      headers: {
        origin: "https://black-course.book.teeitup.com",
        referer: "https://black-course.book.teeitup.com/"
      }
    });
  });

  it.each(["0", "-1", "1.5", "1e3", "%2024680", "9007199254740992"])(
    "rejects an unsafe TeeItUp facility selector %s",
    (selector) => {
      expect(
        isTeeItUpMetadata({
          aliases: ["play-dc-golf-public"],
          bookingBaseUrl:
            `https://play-dc-golf-public.book.teeitup.com/?course=${selector}`,
          facilityIds: [24680]
        })
      ).toBe(false);
    }
  );

  it("uses the legacy .com booking origin when the course metadata requires it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            id: 5789,
            courseId: "richter-course",
            timeZone: "America/New_York"
          }
        ]
      })
      .mockResolvedValueOnce({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);

    await fetchTeeItUpSlots({
      courseId: "course-richter",
      date: new Date("2026-07-11T00:00:00-04:00"),
      metadata: {
        aliases: ["richter-park-golf-course"],
        bookingBaseUrl: "https://richter-park-golf-course.book.teeitup.com/"
      }
    });

    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: {
        origin: "https://richter-park-golf-course.book.teeitup.com",
        referer: "https://richter-park-golf-course.book.teeitup.com/"
      }
    });
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      headers: {
        origin: "https://richter-park-golf-course.book.teeitup.com",
        referer: "https://richter-park-golf-course.book.teeitup.com/"
      }
    });
  });

  it("learns an exact release date and time from the provider response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            id: 13427,
            courseId: "55c2dea0fe00b30300d44121",
            timeZone: "America/New_York"
          }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          {
            courseId: "55c2dea0fe00b30300d44121",
            teetimes: [],
            message:
              "Tee times will be available to book from Wednesday, July 29, 2026 at 12:00 AM"
          }
        ]
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchTeeItUpTeeSheet({
        courseId: "course-1",
        date: new Date("2026-08-12T00:00:00-04:00"),
        metadata: {
          aliases: ["whitneyfarmsgolfcourse"],
          bookingBaseUrl: "https://whitneyfarmsgolfcourse.book.teeitup.golf/"
        }
      })
    ).resolves.toMatchObject({
      slots: [],
      targetDateStatus: "NOT_OPEN",
      bookingWindowEvidence: {
        daysAhead: 14,
        releaseTimeLocal: "00:00",
        source: "PROVIDER_MESSAGE",
        confidence: 1
      }
    });
  });
});
