import { afterEach, describe, expect, it } from "vitest";
import { followSafeArea } from "./safe-area";

const root = document.documentElement;
const host = window as { EnvrynInsets?: { top(): number; bottom(): number } };

afterEach(() => {
  delete host.EnvrynInsets;
  root.removeAttribute("style");
});

describe("followSafeArea", () => {
  it("leaves the stylesheet's own values alone outside Android", () => {
    followSafeArea();
    expect(root.style.getPropertyValue("--safe-bottom")).toBe("");
  });

  it("uses the size of the system bars, and follows them when they change", () => {
    let bottom = 24;
    host.EnvrynInsets = { top: () => 40, bottom: () => bottom };
    followSafeArea();
    expect(root.style.getPropertyValue("--safe-top")).toBe("40px");
    expect(root.style.getPropertyValue("--safe-bottom")).toBe("24px");

    bottom = 0; // The keyboard opened.
    window.dispatchEvent(new Event("envryn-insets"));
    expect(root.style.getPropertyValue("--safe-bottom")).toBe("0px");
  });
});
