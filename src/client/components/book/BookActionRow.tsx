import { useEffect, useRef, useState, useSyncExternalStore, type FC } from "hono/jsx/dom";

import { STATUS, type UserBookStore } from "./userBookStore";
import { Book, CheckSolid, ChevronDown } from "../../../pages/components/icons";

const STATUS_OPTIONS = [
  { value: STATUS.FINISHED, label: "Read" },
  { value: STATUS.READING, label: "Reading" },
  { value: STATUS.WANT_TO_READ, label: "Want to Read" },
  { value: STATUS.ABANDONED, label: "Abandoned" },
] as const;

const STATUS_LABEL: Record<string, string> = {
  [STATUS.FINISHED]: "Read",
  [STATUS.READING]: "Reading",
  [STATUS.WANT_TO_READ]: "Want to Read",
  [STATUS.ABANDONED]: "Abandoned",
};

export function useUserBook(store: UserBookStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export const BookActionRow: FC<{ store: UserBookStore }> = ({ store }) => {
  const { view, pending } = useUserBook(store);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const status = view?.status ?? null;
  const busy = pending > 0;

  return (
    <>
      <div class="relative" ref={rootRef}>
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open ? "true" : "false"}
          aria-busy={busy ? "true" : "false"}
          class={`btn btn-outline ${status ? "is-selected" : ""} ${busy ? "opacity-80" : ""}`}
          onClick={() => setOpen((o) => !o)}
        >
          <span class="flex items-center gap-1.5 capitalize">
            <span>{(status && STATUS_LABEL[status]) || status || "Want to Read"}</span>
            <ChevronDown class="h-4 w-4 opacity-70" />
          </span>
        </button>
        <div
          role="listbox"
          class={`absolute z-10 mt-1 w-48 rounded-lg bg-card shadow-lg ring-1 ring-border transition-[opacity,visibility] duration-100 ease-in-out ${
            open ? "visible opacity-100" : "invisible opacity-0"
          }`}
        >
          <div class="p-1">
            {STATUS_OPTIONS.map((option) => {
              const selected = status === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={selected ? "true" : "false"}
                  class={`focus-ring relative my-0.5 min-h-10 w-full cursor-pointer rounded-[4px] px-3 py-2 text-left text-sm ${
                    selected
                      ? "bg-[var(--butter)] font-semibold text-foreground"
                      : "text-foreground hover:bg-muted"
                  }`}
                  onClick={() => {
                    setOpen(false);
                    if (!selected) void store.update({ status: option.value });
                  }}
                >
                  <span class="block truncate">{option.label}</span>
                  {selected && (
                    <span class="absolute inset-y-0 right-2 flex items-center" aria-hidden="true">
                      <CheckSolid class="h-4 w-4" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <button
        type="button"
        aria-pressed={view?.owned ? "true" : "false"}
        class="btn btn-outline"
        onClick={() => void store.update({ owned: !view?.owned })}
      >
        <span class="flex items-center gap-1.5">
          <Book class="h-4 w-4" />
          {view?.owned ? "Owned" : "Own"}
        </span>
      </button>
    </>
  );
};
