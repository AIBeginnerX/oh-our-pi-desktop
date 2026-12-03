import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { sidebarEnvironmentProjectKeys } from "./sidebarProjectGrouping";

describe("sidebar environment scope", () => {
  it("includes every project on the selected machine, excluding other members of mixed groups", () => {
    const local = EnvironmentId.make("local");
    const remote = EnvironmentId.make("remote");
    const ref = (environmentId: EnvironmentId, id: string) => ({
      environmentId,
      projectId: ProjectId.make(id),
    });
    const groups = [
      { memberProjectRefs: [ref(local, "shared"), ref(remote, "shared")] },
      { memberProjectRefs: [ref(remote, "second")] },
      { memberProjectRefs: [ref(local, "only-local")] },
    ];
    expect([...sidebarEnvironmentProjectKeys(groups, remote)]).toEqual([
      "remote:shared",
      "remote:second",
    ]);
    expect([...sidebarEnvironmentProjectKeys(groups, local)]).toEqual([
      "local:shared",
      "local:only-local",
    ]);
    expect(sidebarEnvironmentProjectKeys([], remote).size).toBe(0);
  });
});
