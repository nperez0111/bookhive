import { describe, expect, test } from "bun:test";
import { StarDisplay } from "./StarDisplay";

function render(rating: number, size: "sm" | "md" = "md") {
  return (<StarDisplay rating={rating} size={size} class="fixture-rating" />).toString();
}

describe("StarDisplay compact SVG layers", () => {
  test.each([0, 1, 2, 3, 4, 5])("integer rating %s needs only five paths", (rating) => {
    const html = render(rating);
    expect(html.match(/<svg /g)).toHaveLength(5);
    expect(html.match(/<path /g)).toHaveLength(5);
    expect(html.match(/text-amber-500/g) ?? []).toHaveLength(rating);
    expect(html.match(/text-muted-foreground\/35/g) ?? []).toHaveLength(5 - rating);
    expect(html).not.toContain("clip-path");
    expect(html).toContain('class="fixture-rating"');
    expect(html.match(/viewBox="0 0 24 24"/g)).toHaveLength(5);
  });

  test.each([0.5, 1.5, 2.5, 3.5, 4.5])("half rating %s retains the clipped overlay", (rating) => {
    const html = render(rating, "sm");
    expect(html.match(/<svg /g)).toHaveLength(5);
    expect(html.match(/<path /g)).toHaveLength(6);
    expect(html.match(/clip-path:inset\(0 50% 0 0\)/g)).toHaveLength(1);
    expect(html.match(/text-amber-500/g)).toHaveLength(Math.ceil(rating));
    expect(html.match(/text-muted-foreground\/35/g)).toHaveLength(5 - Math.floor(rating));
    expect(html.match(/class="w-4"/g)).toHaveLength(5);
  });

  test("arbitrary fractions and out-of-range values preserve the clamped fill", () => {
    expect(render(2.25)).toContain("clip-path:inset(0 75% 0 0)");
    expect(render(-1)).toBe(render(0));
    expect(render(7)).toBe(render(5));
    expect(render(0)).toContain('class="relative inline-flex w-6"');
  });
});
