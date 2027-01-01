import { readFile, type StateFile } from "../src/lib/stateFile.js";

/** A check-off file in a form that people can read, for tests and for when
 * something is wrong with one. `file` can also be what was decrypted. */
export function readable(contents: StateFile | Record<string, unknown>) {
  const file = "latest" in contents ? (contents as StateFile) : readFile(contents, 0);
  const names = ["none", "done", "dismissed", "not done any more"];
  return {
    log: [...file.log.values()].map(({ place: { key, series }, id, by, state, time, count, device }) => {
      const [item, occurrence, person] = series ? (JSON.parse(key) as string[]) : [`#${key}`, "?", "?"];
      return { id, item, occurrence, person, by, state, at: new Date(time).toISOString(), time, count, device };
    }),
    repeats: [...file.rows.values()].map(({ item, track, person, years, times }) => ({
      item,
      track,
      person,
      days: [...years].flatMap(([year, codes]) =>
        [...codes].flatMap((code, day) => (code ? [`${new Date(Date.UTC(year, 0, 1 + day)).toISOString().slice(0, 10)} ${names[code]}`] : []))
      ),
      times: [...times].map(([at, code]) => `${at} ${names[code]}`),
    })),
    once: file.once.map(({ year, codes }) => ({ year, prints: [...codes].map(([print, code]) => `${print} ${names[code]}`) })),
  };
}
