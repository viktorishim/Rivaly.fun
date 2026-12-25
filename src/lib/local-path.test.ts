import assert from "node:assert/strict";
import test from "node:test";
import { localPath } from "./local-path.ts";

test("pages on this site are kept", () => {
  for (const ok of ["/home", "/", "/rooms/1?side=yes#chat", "/profile/vee", "/search?q=a//b", "/x?next=https://other.test"]) assert.equal(localPath(ok), ok);
});

test("anything that could lead to another site goes home", () => {
  for (const bad of [null, undefined, "", "home", "https://other.test", "//other.test", "/\\other.test", "\\\\other.test", "@other.test", ".other.test", "javascript:alert(1)", "/\t/other.test", "/\n/other.test", "/a\\b", " /home"])
    assert.equal(localPath(bad), "/home", String(bad));
});

test("whatever comes back stays on this site", () => {
  for (const raw of ["@other.test", "//other.test", "/\t/other.test", "/ok"]) assert.equal(new URL(localPath(raw), "https://rivaly.test").host, "rivaly.test");
});
