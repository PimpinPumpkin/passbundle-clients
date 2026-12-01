// Keykeeper: an MSP's own company, whose seats are free in a month when its
// other clients bring enough: what the console's Seats section says about it,
// and what it says before a change (DESIGN.md, "An MSP's own company"). Every
// figure is the server's, from the same readings as the invoice: nothing here
// works out what's free. An I18nService takes up to three values, so each
// message has three at most, and a line is several of them.

import { ApiService } from "@bitwarden/common/abstractions/api.service";
import { Translate } from "@bitwarden/common/billing/keykeeper/plan-words";

import { dayLabel, monthLabel, MspClientSeats, MspSeats, proratedText } from "./msp-seats";

/** Marks a client as the MSP's own company, in place of any other, or with null clears the mark. */
export async function setOwnCompany(
  api: ApiService,
  mspId: string,
  organizationId: string | null,
): Promise<void> {
  const path = `/keykeeper/msp/${mspId}/own-company`;
  if (organizationId == null) {
    await api.send("DELETE", path, null, true, false);
  } else {
    await api.send("PUT", path, { organizationId }, true, false);
  }
}

/** The clients an admin can choose from: those the pool covers now, which the server says. */
export function ownCompanyChoices(seats: MspSeats): MspClientSeats[] {
  return seats.thisMonth ? seats.clients.filter((c) => c.markCounts != null) : [];
}

/**
 * The line in the Seats section. This month: how many seats the other clients
 * have so far, what that comes to at its end, how many it takes, and what
 * that means for their own company. An earlier month: what was free, if
 * anything was. Null where the server doesn't have this.
 */
export function ownCompanyLine(seats: MspSeats, t: Translate): string | null {
  const own = seats.ownCompany;
  if (own == null) {
    return null;
  }
  if (!seats.thisMonth) {
    return own.name != null && own.freeSeats > 0
      ? t("keykeeperMspOwnPast", proratedText(own.freeSeats), own.name, monthLabel(seats.month))
      : null;
  }
  const month = monthLabel(seats.month, "month");
  if (own.freeDays >= seats.daysInMonth) {
    return t("keykeeperMspOwnNothingBilled", month);
  }
  const needed = String(own.seatsNeeded);
  const ratio = String(own.ratio);
  const line = [t("keykeeperMspOwnSoFar", proratedText(own.otherSeats), month, needed)];
  if (own.freeDays > 0) {
    const from = String(own.freeDays + 1).padStart(2, "0");
    line.push(t("keykeeperMspOwnCountsFrom", dayLabel(`${seats.month}-${from}`)));
  }
  // The others' seats only go up as the month goes on, so enough is enough.
  const reached = own.otherSeats >= own.seatsNeeded;
  const expected = own.otherSeatsExpected ?? own.otherSeats;
  if (!reached) {
    line.push(t("keykeeperMspOwnExpected", proratedText(expected)));
  }
  if (own.name == null) {
    line.push(t("keykeeperMspOwnNone", ratio));
  } else if (!own.counts) {
    line.push(t("keykeeperMspOwnNotAllMonth", own.name, month));
  } else if (!reached) {
    line.push(
      expected >= own.seatsNeeded
        ? t("keykeeperMspOwnWouldBeFree", own.name, ratio)
        : t("keykeeperMspOwnWouldBeBilled", own.name),
    );
  } else if (own.freeSeats >= own.seats) {
    line.push(t("keykeeperMspOwnFree", own.name));
  } else {
    line.push(
      t("keykeeperMspOwnPartFree", proratedText(own.freeSeats), own.name, proratedText(own.seats)),
      t("keykeeperMspOwnCap", ratio),
    );
  }
  return line.join(" ");
}

/** The month after `month` (`YYYY-MM`), by name. */
function nextMonth(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return monthLabel(
    number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`,
    "month",
  );
}

/**
 * What to say before `chosen` becomes the MSP's own company (null for none):
 * whether this month can still count, which the server works out, who is
 * billed if it can't, and that the clients' owners see it.
 */
export function ownCompanyChange(
  seats: MspSeats,
  chosen: MspClientSeats | null,
  t: Translate,
): { title: string; content: string } {
  const before = seats.ownCompany?.name ?? null;
  const month = monthLabel(seats.month, "month");
  const content: string[] = [];
  if (chosen == null) {
    content.push(t("keykeeperMspOwnBilled", before ?? "", month));
  } else if (chosen.markCounts) {
    if (before != null) {
      content.push(t("keykeeperMspOwnBilled", before, month));
    }
    content.push(t("keykeeperMspOwnCanCount", month, chosen.name));
  } else {
    content.push(
      before != null
        ? t("keykeeperMspOwnNeither", month, before, chosen.name)
        : t("keykeeperMspOwnBilled", chosen.name, month),
      t("keykeeperMspOwnFromNext", nextMonth(seats.month), chosen.name),
    );
  }
  content.push(t("keykeeperMspOwnOwnersSee"));
  return {
    title:
      chosen == null
        ? t("keykeeperMspOwnClearTitle", before ?? "")
        : t("keykeeperMspOwnMarkTitle", chosen.name),
    content: content.join(" "),
  };
}
