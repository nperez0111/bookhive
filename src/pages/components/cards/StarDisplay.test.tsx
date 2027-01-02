import { describe, expect, test } from "bun:test";
import { render as renderToDom } from "hono/jsx/dom";
import { StarDisplay } from "./StarDisplay";

function render(rating: number, size: "sm" | "md" = "md") {
  return (<StarDisplay rating={rating} size={size} class="fixture-rating" />).toString();
}

describe("StarDisplay compact SVG layers", () => {
  test("finite glyphs and fallback preserve exact output and escape custom classes", () => {
    const path =
      "M9.53 16.93a1 1 0 0 1-1.45-1.05l.47-2.76-2-1.95a1 1 0 0 1 .55-1.7l2.77-.4 1.23-2.51a1 1 0 0 1 1.8 0l1.23 2.5 2.77.4a1 1 0 0 1 .55 1.71l-2 1.95.47 2.76a1 1 0 0 1-1.45 1.05L12 15.63l-2.47 1.3z";
    const ratings = [
      ...Array.from({ length: 11 }, (_, i) => i / 2),
      0.1,
      2.25,
      4.99,
      -1,
      6,
      NaN,
      Infinity,
      -Infinity,
    ];
    const className = "rating\"><script>&'";
    for (const size of ["sm", "md"] as const) {
      for (const rating of ratings) {
        const reference = (
          <div class={className}>
            <div class="-ml-1 flex -space-x-1.5">
              {[1, 2, 3, 4, 5].map((star) => {
                const fill = Math.min(100, Math.max(0, (rating - (star - 1)) * 100));
                return (
                  <svg
                    class={size === "sm" ? "w-4" : "relative inline-flex w-6"}
                    viewBox="0 0 24 24"
                    key={star}
                  >
                    {fill === 0 || fill === 100 ? (
                      <path
                        class={
                          fill === 100
                            ? "fill-current text-amber-500"
                            : "fill-current text-muted-foreground/35"
                        }
                        d={path}
                      />
                    ) : (
                      <>
                        <path class="fill-current text-muted-foreground/35" d={path} />
                        <path
                          style={{ clipPath: `inset(0 ${100 - fill}% 0 0)` }}
                          class="fill-current text-amber-500"
                          d={path}
                        />
                      </>
                    )}
                  </svg>
                );
              })}
            </div>
          </div>
        ).toString();
        const actual = (<StarDisplay rating={rating} size={size} class={className} />).toString();
        expect(actual).toBe(reference);
        expect(actual).not.toContain("<script>");
        expect(
          (
            <section>
              <StarDisplay rating={rating} size={size} class={className} />
            </section>
          ).toString(),
        ).toBe(`<section>${reference}</section>`);
      }
    }
    expect((<StarDisplay rating={4} />).toString()).toBe(
      (<StarDisplay rating={4} size="md" class="" />).toString(),
    );
    // Interleaving another render must not mutate shared nodes or leak classes.
    const first = render(4, "sm");
    render(1.5, "md");
    expect(render(4, "sm")).toBe(first);
  });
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

  test("renders inside a hydrated island", () => {
    class FakeElement {
      innerHTML = "";
      parentNode: FakeElement | null = null;
      childNodes: FakeElement[] = [];
      setAttribute() {}
      appendChild(child: FakeElement) {
        child.parentNode = this;
        this.childNodes.push(child);
      }
      replaceChildren(fragment: FakeElement) {
        this.childNodes = fragment.childNodes;
      }
    }
    const globals = globalThis as unknown as Record<string, unknown>;
    const { document: realDocument } = globals;
    globals["document"] = {
      createDocumentFragment: () => new FakeElement(),
      createElement: () => new FakeElement(),
    };
    try {
      const mount = new FakeElement();
      renderToDom(<StarDisplay rating={4} />, mount as unknown as HTMLElement);
      expect(mount.childNodes[0]?.innerHTML.match(/<svg /g)).toHaveLength(5);
    } finally {
      globals["document"] = realDocument;
    }
  });
});
