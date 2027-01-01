import { expect, test } from "bun:test";
import { DateInput } from "./bookActions";

function leaveField(stored: string | null, typed: string, badInput = false) {
  const saved: string[] = [];
  const field = DateInput({ value: stored, onChange: (value) => saved.push(value) }) as unknown as {
    props: { onInput?: unknown; onChange?: unknown; onBlur: (event: unknown) => void };
  };
  // Hono listens to `input` for both, which fires for every date typed on the way.
  expect(field.props.onInput).toBeUndefined();
  expect(field.props.onChange).toBeUndefined();
  const target = { value: typed, validity: { badInput } };
  field.props.onBlur({ target });
  return { saved, shown: target.value };
}

test("a date is saved once, when editing ends", () => {
  expect(leaveField("2026-03-01T12:00:00.000Z", "2026-04-12").saved).toEqual(["2026-04-12"]);
  expect(leaveField("2026-03-01T12:00:00.000Z", "2026-03-01").saved).toEqual([]);
  expect(leaveField("2026-03-01T12:00:00.000Z", "").saved).toEqual([""]);
});

test("a half-typed date restores the stored one", () => {
  expect(leaveField("2026-03-01T12:00:00.000Z", "", true)).toEqual({
    saved: [],
    shown: "2026-03-01",
  });
});
