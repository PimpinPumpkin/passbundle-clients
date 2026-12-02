import { mock } from "jest-mock-extended";

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { translate } from "@bitwarden/common/billing/keykeeper/plan-messages.spec-util";
import { translateWith } from "@bitwarden/common/billing/keykeeper/plan-words";

import {
  ownCompanyChange,
  ownCompanyChoices,
  ownCompanyLine,
  setOwnCompany,
} from "./msp-own-company";
import { MspClientSeats, MspOwnCompany, MspSeats } from "./msp-seats";

/** As the app translates: with three values at most, whatever a message is given. */
const t = translateWith({
  t: (key, ...values) => translate(key, ...values.filter((v) => v != null).map(String)),
});

function client(id: string, name: string, more: Partial<MspClientSeats> = {}): MspClientSeats {
  return { id, name, current: true, seatDays: 0, prorated: 0, most: 0, today: 0, ...more };
}

const northwind = client("n", "Northwind", { markCounts: false });
const acme = client("a", "Acme Dental", { markCounts: false });

/** December 10, with Northwind marked all month and 60 seats in the other clients. */
function december(own: Partial<MspOwnCompany> | null, more: Partial<MspSeats> = {}): MspSeats {
  return {
    month: "2026-12",
    thisMonth: true,
    months: ["2026-12"],
    daysInMonth: 31,
    through: "2026-12-10",
    clients: [northwind, acme],
    totals: { seatDays: 0, prorated: 0, most: 0, today: 0 },
    ...(own == null
      ? {}
      : {
          ownCompany: {
            id: "n",
            name: "Northwind",
            counts: true,
            seatsNeeded: 50,
            ratio: 5,
            freeDays: 0,
            otherSeats: 19.35,
            otherSeatsExpected: 60,
            seats: 2.58,
            freeSeats: 0,
            ...own,
          },
        }),
    ...more,
  };
}

describe("the line about an MSP's own company", () => {
  const soFar = "Your other clients come to 19.35 seats so far in December, of the 50 needed.";

  it("isn't there on a server that doesn't have this", () => {
    expect(ownCompanyLine(december(null), t)).toBeNull();
    expect(ownCompanyLine(december(null, { thisMonth: false }), t)).toBeNull();
  });

  it("says where the others are, where they'd end up, and what that would mean", () => {
    expect(ownCompanyLine(december({}), t)).toBe(
      `${soFar} At today's count they'd end the month at 60.00. That's enough for Northwind's seats to be free this month if it stays marked, up to one for every 5 of theirs.`,
    );
    expect(ownCompanyLine(december({ otherSeatsExpected: 49.97 }), t)).toBe(
      `${soFar} At today's count they'd end the month at 49.97. That isn't enough, so Northwind's seats would be billed this month.`,
    );
    expect(ownCompanyLine(december({ otherSeatsExpected: 50 }), t)).toContain(
      "That's enough for Northwind's seats",
    );
  });

  it("says what's free once the others have come to enough, exactly the number included", () => {
    expect(ownCompanyLine(december({ otherSeats: 50, seats: 4, freeSeats: 4 }), t)).toBe(
      "Your other clients come to 50.00 seats so far in December, of the 50 needed. That's enough, so Northwind's seats are free this month if it stays marked.",
    );
    expect(ownCompanyLine(december({ otherSeats: 51.37, seats: 12, freeSeats: 10.27 }), t)).toBe(
      "Your other clients come to 51.37 seats so far in December, of the 50 needed. That's enough, so 10.27 of Northwind's 12.00 seats so far are free this month if it stays marked. At most one is free for every 5 of your other clients' seats.",
    );
    expect(ownCompanyLine(december({ otherSeats: 49.97, otherSeatsExpected: 49.97 }), t)).toContain(
      "That isn't enough",
    );
  });

  it("says a company marked for part of the month is billed, however many seats the others have", () => {
    for (const otherSeats of [19.35, 80]) {
      const line = ownCompanyLine(december({ counts: false, otherSeats }), t);
      expect(line).toMatch(
        /Northwind wasn't marked for all of December, so its seats are billed this month\.$/,
      );
      expect(line).not.toMatch(/free/);
    }
  });

  it("says what a company of their own would get while none is marked", () => {
    expect(ownCompanyLine(december({ id: null, name: null, counts: false }), t)).toBe(
      `${soFar} At today's count they'd end the month at 60.00. In a month when they reach it, your own company's seats are free, up to one for every 5 of theirs. Choose your own company below.`,
    );
  });

  it("says which days count while the first aren't billed, and nothing more while none are", () => {
    expect(ownCompanyLine(december({ freeDays: 15 }), t)).toContain(
      `${soFar} Only days from December 16 count, since earlier ones aren't billed. At today's`,
    );
    expect(ownCompanyLine(december({ freeDays: 31, otherSeats: 0 }), t)).toBe(
      "Nothing is billed for December, your own company's seats included.",
    );
  });

  it("says what was free in an earlier month, and nothing if nothing was", () => {
    const november = { month: "2026-11", thisMonth: false, daysInMonth: 30 };
    const free: Partial<MspOwnCompany> = {
      otherSeats: 60,
      otherSeatsExpected: null,
      seats: 12,
      freeSeats: 10.37,
    };
    expect(ownCompanyLine(december(free, november), t)).toBe(
      "10.37 of Northwind's seats were free in November 2026, as your own company's.",
    );
    expect(ownCompanyLine(december({ ...free, freeSeats: 0 }, november), t)).toBeNull();
    expect(ownCompanyLine(december({ id: null, name: null }, november), t)).toBeNull();
  });
});

describe("choosing an MSP's own company", () => {
  it("offers the clients the pool covers now, in this month only", () => {
    const left = client("gone", "Gone Ltd", { current: false, today: null });
    const seats = december({}, { clients: [northwind, acme, left] });
    expect(ownCompanyChoices(seats)).toEqual([northwind, acme]);
    expect(ownCompanyChoices({ ...seats, thisMonth: false })).toEqual([]);
  });

  it("asks the server to mark a client, or to clear the mark", async () => {
    const api = mock<ApiService>();
    await setOwnCompany(api, "msp-1", "org-1");
    await setOwnCompany(api, "msp-1", null);
    expect(api.send.mock.calls).toEqual([
      ["PUT", "/keykeeper/msp/msp-1/own-company", { organizationId: "org-1" }, true, false],
      ["DELETE", "/keykeeper/msp/msp-1/own-company", null, true, false],
    ]);
  });

  const none: Partial<MspOwnCompany> = { id: null, name: null, counts: false };
  const ownersSee = "The owners of each client this changes can see it.";

  it("says before a change partway through that neither company is free, and when the new one can be", () => {
    expect(ownCompanyChange(december({}), acme, t)).toEqual({
      title: "Make Acme Dental your own company?",
      content: `Changing it partway through December means neither Northwind nor Acme Dental is free this month: both are billed. January is the first month that can count for Acme Dental, if it's marked for all of it (UTC). ${ownersSee}`,
    });
    expect(ownCompanyChange(december({}, { month: "2026-11" }), acme, t).content).toContain(
      "December is the first month that can count",
    );
  });

  it("says a company first marked partway through is billed for the month", () => {
    expect(ownCompanyChange(december(none), northwind, t)).toEqual({
      title: "Make Northwind your own company?",
      content: `Northwind's seats are billed for all of December. January is the first month that can count for Northwind, if it's marked for all of it (UTC). ${ownersSee}`,
    });
  });

  it("says when the month can still count, and that the one it replaces is billed", () => {
    const canCount = { ...acme, markCounts: true };
    const counts =
      "December can count for Acme Dental if it stays marked until the month ends (UTC).";
    expect(ownCompanyChange(december(none), canCount, t).content).toBe(`${counts} ${ownersSee}`);
    expect(ownCompanyChange(december({}), canCount, t).content).toBe(
      `Northwind's seats are billed for all of December. ${counts} ${ownersSee}`,
    );
  });

  it("says before clearing it that the company is billed for the whole month", () => {
    expect(ownCompanyChange(december({}), null, t)).toEqual({
      title: "Stop marking Northwind as your own company?",
      content: `Northwind's seats are billed for all of December. ${ownersSee}`,
    });
  });
});
