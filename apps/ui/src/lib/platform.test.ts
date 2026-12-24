import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectFilePicker, hiddenByFilePicker } from "./platform";

describe("hiddenByFilePicker", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    hiddenByFilePicker();
    vi.useRealTimers();
  });

  it("excuses one hide after a picker was requested", () => {
    expect(hiddenByFilePicker()).toBe(false);
    expectFilePicker();
    expect(hiddenByFilePicker()).toBe(true);
    expect(hiddenByFilePicker()).toBe(false);
  });

  it("does not excuse leaving the app much later", () => {
    expectFilePicker();
    vi.advanceTimersByTime(60_000);
    expect(hiddenByFilePicker()).toBe(false);
  });
});
