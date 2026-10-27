import { expect, test } from "vitest";

import { ping } from "@/lib/smoke";

test("ping returns pong", () => {
  expect(ping()).toBe("pong");
});
