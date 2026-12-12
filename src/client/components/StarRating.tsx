import { useEffect, useState, useRef, type FC } from "hono/jsx/dom";

type StarType = "full" | "half" | "empty";

const STAR_PATH =
  "M17.56 21a1 1 0 0 1-.46-.11L12 18.22l-5.1 2.67a1 1 0 0 1-1.45-1.06l1-5.63-4.12-4a1 1 0 0 1-.25-1 1 1 0 0 1 .81-.68l5.7-.83 2.51-5.13a1 1 0 0 1 1.8 0l2.54 5.12 5.7.83a1 1 0 0 1 .81.68 1 1 0 0 1-.25 1l-4.12 4 1 5.63a1 1 0 0 1-.4 1 1 1 0 0 1-.62.18z";

interface StarRatingProps {
  initialRating?: number;
  onChange?: (rating: number) => void;
}

export function calculateStars(rating: number): StarType[] {
  const stars: StarType[] = [];
  const fullStars = Math.floor(rating / 2);
  const hasHalfStar = rating % 2 !== 0;

  for (let i = 0; i < fullStars; i++) {
    stars.push("full");
  }
  if (hasHalfStar) stars.push("half");
  while (stars.length < 5) stars.push("empty");

  return stars;
}

export const StarRating: FC<StarRatingProps> = ({ initialRating = 0, onChange }) => {
  const [rating, setRating] = useState(initialRating);
  // Follow the prop so a server reconcile or a rollback is visible here.
  useEffect(() => setRating(initialRating), [initialRating]);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const calculateRatingFromEvent = (event: MouseEvent): number => {
    if (!containerRef.current) return 0;

    const rect = containerRef.current.getBoundingClientRect();
    const fraction = (event.clientX - rect.left) / rect.width;
    return Math.max(1, Math.min(10, Math.floor(fraction * 10) + 1));
  };

  const handleMouseMove = (event: MouseEvent) => {
    setHoverRating(calculateRatingFromEvent(event));
  };

  const handleClick = (event: MouseEvent) => {
    const newRating = calculateRatingFromEvent(event);
    if (!newRating) return;
    setHoverRating(null);
    setRating(newRating);
    onChange?.(newRating);
  };

  const displayRating = hoverRating ?? rating;
  const stars = calculateStars(displayRating);

  return (
    <div className="flex items-center gap-3">
      <div
        ref={containerRef}
        className="inline-flex min-h-10 cursor-pointer items-center select-none"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverRating(null)}
        onClick={handleClick}
      >
        {stars.map((type, index) => (
          <svg
            key={index}
            className="pointer-events-none size-9 text-muted-foreground/35"
            fill="currentColor"
            viewBox="0 0 24 24"
          >
            <path d={STAR_PATH} />
            <path
              className="text-amber-500"
              d={STAR_PATH}
              style={{
                clipPath: `inset(0 ${type === "full" ? 0 : type === "half" ? 50 : 100}% 0 0)`,
              }}
            />
          </svg>
        ))}
      </div>
      <div className="text-foreground mt-1 w-10 text-lg">
        {displayRating ? `${displayRating / 2}` : ""}
      </div>
    </div>
  );
};
