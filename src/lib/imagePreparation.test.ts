import { expect, test } from "bun:test";
import { markImagePreparation, trackImagePreparation } from "./imagePreparation";

test("image phases use entry time, ignore untracked requests and dispose safely", () => {
  let time = 10;
  const request = new Request("https://example.test/images/private?secret=hidden");
  markImagePreparation(request, "etag");
  const first = trackImagePreparation(request, () => time);
  expect(first.state.phase).toBe("route");
  time = 20;
  markImagePreparation(request, "upstream_headers");
  expect(first.state.since).toBe(20);
  time = 30;
  markImagePreparation(request, "upstream_headers");
  expect(first.state.since).toBe(20);
  const second = trackImagePreparation(request, () => time);
  first.dispose();
  markImagePreparation(request, "response");
  expect(second.state.phase).toBe("response");
  second.dispose();
  markImagePreparation(request, "etag");
  expect(second.state.phase).toBe("response");
  markImagePreparation(undefined, "response");
});
