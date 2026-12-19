import { Script } from "../utils/script";

// Resized simulator captures, not recreated UI. Provenance lives beside the assets.
export function Screenshot({
  name,
  alt,
  width,
  height,
  priority = false,
}: {
  name: string;
  alt: string;
  width: number;
  height: number;
  priority?: boolean;
}) {
  function picture(theme: "light" | "dark", defer: boolean) {
    const file = `${name}${theme === "dark" ? "-dark" : ""}-20261117`;
    const webp = `/screenshots/app/${file}.webp`;
    const png = `/screenshots/app/${file}.png`;
    return (
      <picture class={`app-screenshot-${theme}`} data-viewport-screenshot={defer ? "" : undefined}>
        <source
          type="image/webp"
          srcset={defer ? undefined : webp}
          data-srcset={defer ? webp : undefined}
        />
        <img
          src={defer ? undefined : png}
          data-src={defer ? png : undefined}
          alt={alt}
          aria-hidden={defer ? "true" : undefined}
          width={width}
          height={height}
          class="block h-auto w-full"
          loading={defer ? undefined : "lazy"}
          fetchpriority={priority ? "high" : undefined}
          decoding="async"
        />
      </picture>
    );
  }
  return (
    <div class="marketing-screenshot" style={`aspect-ratio:${width}/${height}`}>
      {picture("light", true)}
      {picture("dark", true)}
      <noscript>{picture("light", false)}</noscript>
    </div>
  );
}

export function ScreenshotScript() {
  return (
    <Script
      script={(document) => {
        const pictures = document.querySelectorAll("picture[data-viewport-screenshot]");
        const load = (picture: Element) => {
          const source = picture.querySelector<HTMLSourceElement>("source[data-srcset]")!;
          const image = picture.querySelector<HTMLImageElement>("img[data-src]")!;
          source.srcset = source.dataset["srcset"]!;
          image.src = image.dataset["src"]!;
          image.removeAttribute("aria-hidden");
        };
        if (!("IntersectionObserver" in window)) {
          pictures.forEach(load);
          return;
        }
        const observer = new IntersectionObserver(
          (entries) => {
            for (const { target, isIntersecting, intersectionRatio } of entries) {
              if (!isIntersecting || intersectionRatio === 0) continue;
              load(target);
              observer.unobserve(target);
            }
          },
          { threshold: [0, 0.0001] },
        );
        pictures.forEach((picture) => observer.observe(picture));
      }}
    />
  );
}
