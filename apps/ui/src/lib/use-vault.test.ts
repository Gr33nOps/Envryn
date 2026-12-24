import { describe, expect, it } from "vitest";
import type { Secret } from "./envryn-data";
import { mergeProjects } from "./use-vault";

const secret = (project: string, environment: Secret["environment"] = "Production") =>
  ({ id: project + environment, project, environment }) as Secret;

describe("mergeProjects", () => {
  it("counts secrets under a stored project whatever the capitalisation", () => {
    const [project, ...rest] = mergeProjects(
      [{ id: "stored", name: "Website", environments: [] }],
      [secret("website"), secret("Website"), secret("Website", "—")],
    );
    expect(rest).toEqual([]);
    expect(project).toEqual({
      id: "stored",
      name: "Website",
      environments: [
        { name: "Production", count: 2 },
        { name: "—", count: 1 },
      ],
    });
  });

  it("gives similar and non-Latin names IDs of their own", () => {
    const ids = mergeProjects(
      [],
      [secret("a-b"), secret("a b"), secret("東京"), secret("café")],
    ).map((project) => project.id);
    expect(new Set(ids).size).toBe(4);
  });

  it("does not list secrets without a project as one", () => {
    expect(mergeProjects([], [secret("Unassigned"), secret("")])).toEqual([]);
  });
});
