import { describe, expect, it } from "vitest";
import { parseEnvFile } from "./env-file";

const parseEnvText = (text: string) => parseEnvFile(text).entries;

describe("parseEnvText (adversarial: malformed .env content)", () => {
  it("returns an empty list for content with no KEY=VALUE lines, rather than throwing", () => {
    expect(() => parseEnvText("")).not.toThrow();
    expect(parseEnvText("")).toEqual([]);
    expect(parseEnvText("just some prose\nwith no equals signs anywhere")).toEqual([]);
  });

  it("skips lines that don't match the grammar instead of crashing on them", () => {
    const malformed = [
      "not-a-valid-line",
      "====",
      "",
      "# comment only",
      "NOVALUEHERE",
      "=".repeat(500),
      "=only-a-value",
      "   ",
      "-*+invalid+key+chars=value",
    ].join("\n");
    expect(() => parseEnvText(malformed)).not.toThrow();
    const result = parseEnvText(malformed);
    // None of the above lines are valid KEY=VALUE pairs, so nothing should
    // be extracted -- the important thing is that the parser degrades to
    // "found nothing" rather than throwing or extracting garbage.
    expect(result).toEqual([]);
  });

  it("handles a pathologically long single line without throwing or hanging", () => {
    const hugeValue = "A".repeat(1_000_000);
    const input = `HUGE_VAR=${hugeValue}`;
    const start = Date.now();
    const result = parseEnvText(input);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(1000);
    expect(result).toEqual([{ key: "HUGE_VAR", value: hugeValue }]);
  });

  it("handles embedded null-like and control characters without throwing", () => {
    // Actual NUL bytes cannot round-trip through a JS string the way a real
    // pasted clipboard value might carry them, but control characters and
    // other non-printable content are a realistic adversarial paste.
    const withControlChars = "KEY=valuewith control chars";
    expect(() => parseEnvText(withControlChars)).not.toThrow();
    const result = parseEnvText(withControlChars);
    expect(result).toEqual([{ key: "KEY", value: "valuewith control chars" }]);
  });

  it("parses genuinely valid lines correctly even when interleaved with malformed ones", () => {
    const mixed = [
      "not-valid",
      "GOOD_KEY=good-value",
      "====",
      'QUOTED="quoted value"',
      "# a comment",
      "ANOTHER_GOOD=123",
    ].join("\n");
    expect(parseEnvText(mixed)).toEqual([
      { key: "GOOD_KEY", value: "good-value" },
      { key: "QUOTED", value: "quoted value" },
      { key: "ANOTHER_GOOD", value: "123" },
    ]);
  });

  it("does not crash on a key with no value after the equals sign", () => {
    expect(() => parseEnvText("EMPTY_VALUE=")).not.toThrow();
    // An empty value is filtered out (both key and value must be non-empty
    // per the function's own contract), not stored as a blank secret.
    expect(parseEnvText("EMPTY_VALUE=")).toEqual([]);
  });
});

describe("parseEnvFile", () => {
  it("drops comments after a value but keeps a # that belongs to it", () => {
    expect(
      parseEnvText(
        ["PLAIN=abc # note", 'QUOTED="a # b" # note', "HASH=abc#def", "ONLY= # nothing"].join("\n"),
      ),
    ).toEqual([
      { key: "PLAIN", value: "abc" },
      { key: "QUOTED", value: "a # b" },
      { key: "HASH", value: "abc#def" },
    ]);
  });

  it("reads a quoted value that runs over several lines", () => {
    const text = ['KEY="-----BEGIN-----', "line two", '-----END-----"', "NEXT=1"].join("\n");
    expect(parseEnvText(text)).toEqual([
      { key: "KEY", value: "-----BEGIN-----\nline two\n-----END-----" },
      { key: "NEXT", value: "1" },
    ]);
  });

  it("does not swallow the rest of the file after a stray quote", () => {
    expect(parseEnvText('A="oops\nB=2')).toEqual([
      { key: "A", value: '"oops' },
      { key: "B", value: "2" },
    ]);
  });

  it("keeps an escaped quote inside double quotes", () => {
    expect(parseEnvText(String.raw`A="say \"hi\"" # c`)).toEqual([
      { key: "A", value: String.raw`say \"hi\"` },
    ]);
  });

  it("reports the lines it left out", () => {
    expect(parseEnvFile("A=1\n\n# note\nnot a variable\nEMPTY=\n").skipped).toEqual([4, 5]);
  });

  it("reads files that start with a byte order mark", () => {
    expect(parseEnvText("\uFEFFA=1")).toEqual([{ key: "A", value: "1" }]);
  });
});
