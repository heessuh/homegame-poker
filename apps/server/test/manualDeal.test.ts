import { describe, expect, it } from "vitest";
import { UserError } from "../src/table.js";
import { checkDown, rig, seatAll } from "./helpers.js";

const handNo = (r: ReturnType<typeof rig>) => r.table.viewFor(r.ids[0]!).hand?.handNumber ?? 0;

function manualTable() {
  const r = rig(3, { dealMode: "manual" });
  seatAll(r);
  return r;
}

describe("manual dealing", () => {
  it("Start game deals the first hand; later hands wait for the host's Deal", () => {
    const r = manualTable();
    const host = r.ids[0]!;
    r.table.hostStart(host);
    r.clock.advance(1000);
    expect(handNo(r)).toBe(1);
    checkDown(r);
    r.clock.advance(60_000);
    expect(handNo(r)).toBe(1);
    expect(r.table.viewFor(r.ids[1]!).waitingForDeal).toBe(true);
    expect(r.table.viewFor(r.ids[1]!).nextHandInMs).toBeNull();
    expect(() => r.table.hostDeal(r.ids[1]!)).toThrow(/host/);
    r.table.hostDeal(host);
    expect(r.table.viewFor(host).waitingForDeal).toBe(false);
    r.clock.advance(1000);
    expect(handNo(r)).toBe(2);
  });

  it("refuses Deal while a hand is running or before the game starts", () => {
    const r = manualTable();
    const host = r.ids[0]!;
    expect(() => r.table.hostDeal(host)).toThrow(UserError);
    r.table.hostStart(host);
    r.clock.advance(1000);
    expect(() => r.table.hostDeal(host)).toThrow(/hand is over/);
  });

  it("switching to manual during the break stops the countdown; switching back deals on its own", () => {
    const r = rig(3);
    seatAll(r);
    const host = r.ids[0]!;
    r.table.hostStart(host);
    r.clock.advance(1000);
    checkDown(r);
    r.clock.advance(2000);
    r.table.hostConfig(host, { dealMode: "manual" });
    expect(r.table.viewFor(host).config.dealMode).toBe("manual");
    r.clock.advance(30_000);
    expect(handNo(r)).toBe(1);
    r.table.hostConfig(host, { dealMode: "auto" });
    r.clock.advance(1000);
    expect(handNo(r)).toBe(2);
  });

  it("a change of dealing made mid-hand applies at once", () => {
    const r = rig(3);
    seatAll(r);
    const host = r.ids[0]!;
    r.table.hostStart(host);
    r.clock.advance(1000);
    r.table.hostConfig(host, { dealMode: "manual" });
    expect(r.table.viewFor(host).config.dealMode).toBe("manual");
    checkDown(r);
    r.clock.advance(30_000);
    expect(handNo(r)).toBe(1);
    expect(() => r.table.hostConfig(host, { dealMode: "sometimes" as never })).toThrow(UserError);
  });
});

describe("seat action labels", () => {
  it("show dollars and cents in cash games, like the log", () => {
    const r = rig(3, { money: "cents", smallBlind: 10, bigBlind: 20, minBuyIn: 100, maxBuyIn: 5000 });
    seatAll(r, undefined, 1000);
    r.table.hostStart(r.ids[0]!);
    r.clock.advance(1000);
    const v = r.table.viewFor(r.ids[0]!);
    const actor = v.seats[v.hand!.toActSeat!]!.playerId;
    r.table.action(actor, { type: "call" });
    const label = r.table.viewFor(r.ids[0]!).seats.find((s) => s?.playerId === actor)!.lastAction;
    expect(label).toBe("Call $0.20");
  });

  it("keep plain numbers in chip games", () => {
    const r = rig(3);
    seatAll(r);
    r.table.hostStart(r.ids[0]!);
    r.clock.advance(1000);
    const v = r.table.viewFor(r.ids[0]!);
    const actor = v.seats[v.hand!.toActSeat!]!.playerId;
    r.table.action(actor, { type: "call" });
    expect(r.table.viewFor(r.ids[0]!).seats.find((s) => s?.playerId === actor)!.lastAction).toBe("Call 2");
  });
});
