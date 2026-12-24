export interface EnvEntry {
  key: string;
  value: string;
}

export interface EnvFile {
  entries: EnvEntry[];
  /** Line numbers, from 1, that hold something other than a variable with a value. */
  skipped: number[];
}

/**
 * Read a `.env` file: an optional leading `export`, a bare or quoted value,
 * `#` comments and blank lines.
 *
 * A quoted value may run over several lines, which is how private keys are
 * usually written. What is inside the quotes is kept exactly as it is:
 * `\n` and `${VAR}` are not expanded, because tools disagree about them.
 * A line that cannot be read is reported instead of guessed at.
 */
export function parseEnvFile(text: string): EnvFile {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const entries: EnvEntry[] = [];
  const skipped: number[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? "";
    if (!line || line.startsWith("#")) continue;

    const match = /^(?:export\s+)?([A-Za-z_][\w.-]*)\s*=(.*)$/.exec(line);
    const key = match?.[1];
    const rest = match?.[2];
    if (!key || rest === undefined) {
      skipped.push(index + 1);
      continue;
    }

    const quoted = readQuoted(lines, index, rest.trimStart());
    // Outside quotes, " #" starts a comment. A "#" inside a word does not.
    const value = quoted ? quoted.value : rest.replace(/\s#.*$/, "").trim();
    if (value) entries.push({ key, value });
    else skipped.push(index + 1);
    if (quoted) index = quoted.lastLine;
  }
  return { entries, skipped };
}

/** The text between quotes starting at `start`, or null if it is not a quoted value. */
function readQuoted(
  lines: string[],
  first: number,
  start: string,
): { value: string; lastLine: number } | null {
  const quote = start[0];
  if (quote !== '"' && quote !== "'") return null;
  const parts: string[] = [];
  for (let index = first; index < lines.length; index += 1) {
    const text = index === first ? start.slice(1) : (lines[index] ?? "");
    const end = closingQuote(text, quote);
    if (end >= 0) {
      const after = text.slice(end + 1).trim();
      // Something follows the quote, so it was part of the value after all.
      if (after && !after.startsWith("#")) return null;
      parts.push(text.slice(0, end));
      return { value: parts.join("\n"), lastLine: index };
    }
    parts.push(text);
  }
  return null;
}

/** Position of the closing quote. In double quotes, `\"` does not close. */
function closingQuote(text: string, quote: string): number {
  for (let index = 0; index < text.length; index += 1) {
    if (quote === '"' && text[index] === "\\") index += 1;
    else if (text[index] === quote) return index;
  }
  return -1;
}
