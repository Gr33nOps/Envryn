import { describe, expect, it } from "vitest";
import { joinDetailsError } from "./pairing";

describe("joinDetailsError", () => {
  it("accepts what the other device shows, spaces and IPv6 included", () => {
    expect(joinDetailsError("192.168.1.20", "43123", "482731")).toBeNull();
    expect(joinDetailsError("fe80::1", " 1 ", "482 731")).toBeNull();
  });
  it("names the first thing that is wrong", () => {
    expect(joinDetailsError(" ", "1", "482731")).toMatch(/address/);
    for (const port of ["", "0", "65536", "80x", "-1"]) {
      expect(joinDetailsError("a", port, "482731")).toMatch(/port/);
    }
    for (const code of ["", "12345", "1234567", "abcdef"]) {
      expect(joinDetailsError("a", "1", code)).toMatch(/pairing code/);
    }
  });
});
