import { dropIndex, matchesQuery, pinnedFirst } from "./format";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filterCommands, folderName, mergeSettings, quotaSummary, timeAgo, uniqueMeters } from "./format";

describe("folderName", () => {
  it("zvládne lomky Windows aj obyčajné, aj lomku na konci", () => {
    expect(folderName("C:\\Projekty\\Kartoteka")).toBe("Kartoteka");
    expect(folderName("C:/Projekty/eshop/")).toBe("eshop");
  });
});

describe("timeAgo", () => {
  afterEach(() => vi.useRealTimers());

  it("píše, ako dávno to bolo", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00Z"));
    expect(timeAgo(null)).toBe("");
    expect(timeAgo("2026-12-19T11:59:50Z")).toBe("teraz");
    expect(timeAgo("2026-12-19T11:55:00Z")).toBe("pred 5 min");
    expect(timeAgo("2026-12-19T09:00:00Z")).toBe("pred 3 h");
    expect(timeAgo("2026-12-18T10:00:00Z")).toBe("včera");
  });
});

describe("filterCommands", () => {
  const local = [{ name: "usage" }, { name: "model" }, { name: "new" }];
  const agent = [{ name: "compact" }, { name: "model" }, { name: "code-review" }];
  const names = (typed: string) => filterCommands(typed, local, agent).map((c) => c.name);

  it("bez lomky alebo s medzerou neponúka nič", () => {
    expect(names("ahoj")).toEqual([]);
    expect(names("/model sonnet")).toEqual([]);
  });

  it("samotná lomka ponúkne všetko, vlastné príkazy prvé a bez duplicít", () => {
    expect(names("/")).toEqual(["usage", "model", "new", "compact", "code-review"]);
  });

  it("čo sa textom začína, ide pred to, čo ho len obsahuje", () => {
    expect(names("/co")).toEqual(["compact", "code-review"]);
    expect(names("/e")).toEqual(["usage", "model", "new", "code-review"]);
  });

  it("nezáleží na veľkosti písmen", () => {
    expect(names("/USA")).toEqual(["usage"]);
  });
});

describe("limity predplatného", () => {
  const pools = [
    { poolId: "plan", meters: [
      { meterId: "five_hour", label: "5-hour limit", usedPercent: 41.6 },
      { meterId: "seven_day", label: "Weekly limit", usedPercent: 9.2 },
      { meterId: "bez_udajov", label: "Niečo" },
    ] },
    { poolId: "seven_day_fable", meters: [{ meterId: "seven_day", label: "Weekly limit", usedPercent: 19 }] },
  ];

  it("krátky text berie len plán a známe limity", () => {
    expect(quotaSummary(pools)).toBe("limit 5 h 42 % · limit týždeň 9 %");
    expect(quotaSummary([])).toBe("");
  });

  it("ten istý limit z dvoch skupín ostane len raz a bez údajov vypadne", () => {
    expect(uniqueMeters(pools).map((m) => `${m.meterId}:${m.usedPercent}`)).toEqual(["five_hour:41.6", "seven_day:9.2"]);
  });
});

describe("mergeSettings", () => {
  it("doplní len to, čo v okne chýba, a cudzie kľúče ignoruje", () => {
    const local = { "agentbar.theme": "rain" };
    const file = { "agentbar.theme": "xmas", "agentbar.zoom": "1.2", "ine.nastavenie": "x", "agentbar.zle": 5 };
    expect(mergeSettings(local, file, "agentbar.")).toEqual({ "agentbar.zoom": "1.2" });
  });

  it("keď má okno všetko, nič nepridá", () => {
    expect(mergeSettings({ "agentbar.theme": "rain" }, { "agentbar.theme": "xmas" }, "agentbar.")).toEqual({});
  });
});

describe("matchesQuery", () => {
  it("nehľadí na diakritiku ani veľkosť písmen", () => {
    expect(matchesQuery("Oprava blikania izby", "IZBY")).toBe(true);
    expect(matchesQuery("Kartotéka pacientov", "kartoteka")).toBe(true);
  });
  it("chce všetky slová, v ľubovoľnom poradí", () => {
    expect(matchesQuery("Oprava blikania izby", "izby oprava")).toBe(true);
    expect(matchesQuery("Oprava blikania izby", "izby motív")).toBe(false);
  });
  it("prázdne hľadanie sedí na všetko", () => {
    expect(matchesQuery("čokoľvek", "")).toBe(true);
  });
});

describe("dropIndex", () => {
  it("vráti počet kariet naľavo od myši", () => {
    expect(dropIndex([50, 150, 250], 10)).toBe(0);
    expect(dropIndex([50, 150, 250], 160)).toBe(2);
    expect(dropIndex([50, 150, 250], 999)).toBe(3);
  });
});

describe("pinnedFirst", () => {
  it("dá pripnuté dopredu a ostatné nechá v pôvodnom poradí", () => {
    expect(pinnedFirst(["a", "b", "c", "d"], (x) => x === "c" || x === "d")).toEqual(["c", "d", "a", "b"]);
  });
});
