import { describe, expect, it } from "vite-plus/test";

import { githubMediaFetchUrl, githubMediaRepository } from "./githubMedia.ts";

const repositoryOf = (source: string) => {
  const fetchUrl = githubMediaFetchUrl(source);
  return fetchUrl === null ? undefined : githubMediaRepository(fetchUrl);
};

describe("githubMediaRepository", () => {
  it("names the repository of file and legacy attachment URLs", () => {
    expect(repositoryOf("https://raw.githubusercontent.com/acme/app/main/docs/a.png")).toBe(
      "acme/app",
    );
    expect(repositoryOf("https://github.com/acme/app/blob/main/docs/a.png?raw=true")).toBe(
      "acme/app",
    );
    expect(repositoryOf("https://github.com/acme/app/assets/123/abc-def")).toBe("acme/app");
  });

  it("names none for an upload addressed by id alone or an LFS pointer", () => {
    expect(repositoryOf("https://github.com/user-attachments/assets/abc-def")).toBeNull();
    expect(
      repositoryOf("https://media.githubusercontent.com/media/acme/app/main/a.png"),
    ).toBeNull();
  });
});
