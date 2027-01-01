import { describe, expect, it } from "vitest";
import { fromBase64, generateSymmetricKey } from "@schedule-app/crypto";
import {
  emptyGroup, ITEM, LEAST_BYTES, newSection, openSection, readGroup, sectionKeys, sectionSize, writeGroup,
} from "../src/lib/groupFile.js";
import type { CheckoffFile } from "@schedule-app/shared";
import { applyChanges, stateIn, type StateFile } from "../src/lib/stateFile.js";

const FILE = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const NOW = Date.UTC(2027, 0, 1);
// Long, as encrypted text can have any short word in it by chance.
const ADA = "person-ada-lovelace";
const [plants, party] = [generateSymmetricKey(), generateSymmetricKey()];
const again = (contents: unknown) => readGroup(JSON.parse(JSON.stringify(contents)));

function checked(occurrences: string[], state: StateFile = newSection(plants)): StateFile {
  applyChanges(
    state,
    occurrences.map((occurrence, i) => ({
      id: `d.${occurrence}`, item: ITEM, occurrence, person: ADA, by: ADA, state: "done" as const, time: NOW + i, count: 0, device: "d",
    }))
  );
  return state;
}
const isDone = (state: StateFile, occurrence = "") => stateIn(state, ITEM, occurrence, ADA) === "done";
const two = () =>
  writeGroup(emptyGroup(), FILE, [
    { itemKey: plants, state: checked(["2027-01-01@09:00"]) },
    { itemKey: party, state: checked([""]) },
  ]);

describe("a group file", () => {
  it("gives each item back its own state", () => {
    const group = again(two());
    const [a, b] = [plants, party].map((key) => openSection(group, FILE, key, NOW + 1000));
    expect(a!.kind === "here" && isDone(a.state, "2027-01-01@09:00")).toBe(true);
    expect(b!.kind === "here" && isDone(b.state)).toBe(true);
    expect(openSection(group, FILE, generateSymmetricKey(), NOW).kind).toBe("none");
  });

  it("can't be read for an item that someone doesn't have", () => {
    const contents = two() as { sections: Record<string, string> };
    const { tag } = sectionKeys(FILE, party);
    // With the key of the other item, also if its section is put in this one's place.
    const moved = { ...contents, sections: { [sectionKeys(FILE, plants).tag]: contents.sections[tag]! } };
    expect(openSection(again(moved), FILE, plants, NOW).kind).toBe("damaged");
    for (const word of [ADA, "2027-01-01", "foldedUntil", plants, party]) expect(JSON.stringify(contents)).not.toContain(word);
  });

  it("doesn't show from two versions which section changed", () => {
    const before = two() as { sections: Record<string, string> };
    const group = again(before);
    const open = (key: string) => {
      const section = openSection(group, FILE, key, NOW + 1000);
      if (section.kind !== "here") throw new Error(section.kind);
      return section.state;
    };
    const after = writeGroup(group, FILE, [
      { itemKey: plants, state: open(plants) },
      { itemKey: party, state: checked(["a"], open(party)) },
    ]) as typeof before;
    const size = (part: string) => fromBase64(part).length;
    expect(Object.keys(after.sections)).toEqual(Object.keys(before.sections));
    for (const [tag, part] of Object.entries(after.sections)) {
      expect(part).not.toBe(before.sections[tag]);
      expect(size(part)).toBe(size(before.sections[tag]!));
      expect(size(part)).toBe(sectionSize(size(part)));
    }
  });

  it("doubles the size of a section, until twice as much wouldn't fit in a file", () => {
    const KB = 1024;
    const sizes = [0, 1, KB, KB + 1, 2 * KB, 3 * KB, 5 * KB, 33 * KB, 64 * KB, 64 * KB + 1, 70 * KB];
    expect(sizes.map((needed) => sectionSize(needed) / KB)).toEqual([1, 1, 1, 2, 2, 4, 8, 64, 64, 65, 70]);
  });

  it("carries what it can't open along, and never makes a section smaller", () => {
    const long = Array.from({ length: 90 }, (_, i) => `entry ${i}`);
    const first = writeGroup(emptyGroup(), FILE, [
      { itemKey: plants, state: checked(long) },
      { itemKey: party, state: checked([""]) },
    ]) as { sections: Record<string, string> };
    const [mine, theirs] = [plants, party].map((key) => sectionKeys(FILE, key).tag);
    const second = writeGroup(again({ ...first, later: 1 }), FILE, [{ itemKey: plants, state: newSection(plants) }]) as typeof first;
    expect(second.sections[theirs!]).toBe(first.sections[theirs!]);
    expect(second.sections[mine!]!.length).toBe(first.sections[mine!]!.length);
    expect(fromBase64(first.sections[mine!]!).length).toBeGreaterThan(LEAST_BYTES);
    expect(second).toMatchObject({ later: 1 });
  });

  it("says where an item went, and nothing else about it", () => {
    const to: CheckoffFile = { eventId: OTHER, viewToken: "v", editToken: "e", eventKey: generateSymmetricKey() };
    const group = again(writeGroup(again(two()), FILE, [{ itemKey: plants, movedTo: to }]));
    expect(openSection(group, FILE, plants, NOW + 1000)).toEqual({ kind: "moved", to });
    expect(openSection(group, FILE, party, NOW + 1000).kind).toBe("here");
    // It makes room.
    const long = checked(Array.from({ length: 90 }, (_, i) => `entry ${i}`));
    const full = again(writeGroup(emptyGroup(), FILE, [{ itemKey: plants, state: long }]));
    const left = again(writeGroup(full, FILE, [{ itemKey: plants, movedTo: to }]));
    expect([...left.sections.values()].map((part) => fromBase64(part).length)).toEqual([LEAST_BYTES]);
    // Its name in the other file has nothing to do with this one.
    expect(sectionKeys(OTHER, plants).tag).not.toBe(sectionKeys(FILE, plants).tag);
    expect(sectionKeys(OTHER, plants).key).not.toBe(sectionKeys(FILE, plants).key);
  });

  it("remembers that nothing may be added", () => {
    expect(again(writeGroup({ ...emptyGroup(), closed: true }, FILE, [])).closed).toBe(true);
    expect(again(two()).closed).toBe(false);
  });

  it("with a damaged section still has the others, and refuses a newer format", () => {
    const contents = two() as { sections: Record<string, unknown> };
    const { tag } = sectionKeys(FILE, plants);
    for (const broken of ["AAAA", "", "not base64!", 7]) {
      const group = again({ ...contents, sections: { ...contents.sections, [tag]: broken } });
      expect(["none", "damaged"]).toContain(openSection(group, FILE, plants, NOW).kind);
      expect(openSection(group, FILE, party, NOW).kind).toBe("here");
    }
    for (const odd of [null, [], "x", { sections: [] }]) expect(readGroup(odd).sections.size).toBe(0);
    expect(() => readGroup({ v: 2 })).toThrow(/newer version/);
  });
});
