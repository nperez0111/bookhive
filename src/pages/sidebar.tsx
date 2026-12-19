import type { FC } from "hono/jsx";
import { Users, BookOpen, Book, Folder, Compass, House } from "./components/icons";
import { ThemeToggle } from "./components/ThemeToggle";
import { actorLinkId } from "./utils/actorLinkId";

interface SidebarProps {
  currentPath: string;
  pdsEnabled?: boolean;
  user?: {
    did: string;
    handle: string;
    displayName?: string;
    avatar?: string;
  };
}

export const Sidebar: FC<SidebarProps> = async ({ currentPath, pdsEnabled, user }) => {
  const icons = {
    home: House,
    book: BookOpen,
    shelf: Folder,
    compass: Compass,
    activity: Users,
    library: Book,
  };
  const navItems = [
    { href: user ? "/home" : "/", label: "Home", icon: "home", authRequired: false },
    { href: "/my-books", label: "My Books", icon: "book", authRequired: true },
    {
      href: user ? `/shelves/${actorLinkId(user.did, user.handle)}` : "/shelves",
      label: "Shelves",
      icon: "shelf",
      authRequired: true,
    },
    { href: "/explore", label: "Discover", icon: "compass", authRequired: false },
    { href: "/feed", label: "Activity", icon: "activity", authRequired: true },
    { href: "/library", label: "Ebooks", icon: "library", authRequired: true },
  ] as const;
  const visibleItems = navItems.filter((item) => !item.authRequired || user);

  return (
    <nav class="sidebar" aria-label="Main navigation">
      <header>
        <a href="/home" class="focus-ring inline-flex min-h-11 items-center gap-2 rounded-md">
          <img src="/book.svg" alt="" width="30" height="39" />
          <span>BookHive</span>
        </a>
      </header>

      <ul>
        {visibleItems.map((item) => {
          const Glyph = icons[item.icon];
          const isActive =
            currentPath === item.href ||
            (item.icon === "home" && (currentPath === "/" || currentPath === "/home")) ||
            (item.href === "/explore" && currentPath.startsWith("/explore")) ||
            (item.icon === "shelf" && currentPath.startsWith("/shelves")) ||
            (item.icon === "library" && currentPath.startsWith("/library"));
          return (
            <li>
              <a href={item.href} aria-current={isActive ? "page" : undefined}>
                <Glyph class="size-5" />
                {item.label}
              </a>
            </li>
          );
        })}
      </ul>

      {!user && (
        <div class="md:hidden" style="padding: 0.75rem 1rem;">
          <a href="/login" class="btn btn-primary btn-sm w-full text-center">
            Buzz in
          </a>
        </div>
      )}

      <footer>
        {user && <a href={`/profile/${actorLinkId(user.did, user.handle)}/stats`}>Reading stats</a>}
        {pdsEnabled && (
          <a
            href="/pds"
            aria-current={currentPath === "/pds" ? "page" : undefined}
            class="flex items-center gap-2"
          >
            <Users class="size-4 shrink-0" />
            BookHive.social
          </a>
        )}
        {/* Theme toggle — visible on mobile only (hidden on desktop where navbar has it) */}
        <ThemeToggle
          class="flex items-center gap-2 md:!hidden"
          iconClass="size-4 shrink-0"
          label="Toggle theme"
        />
        <a
          href="/privacy-policy"
          aria-current={currentPath === "/privacy-policy" ? "page" : undefined}
          class="flex items-center gap-2"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden
          >
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
          </svg>
          Privacy
        </a>
        <a
          href="/legal"
          aria-current={currentPath === "/legal" ? "page" : undefined}
          class="flex items-center gap-2"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden
          >
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <path d="M7 8h10M7 12h10M7 16h6" />
          </svg>
          Terms
        </a>
        <a
          href="https://github.com/nperez0111/bookhive"
          target="_blank"
          rel="noopener"
          class="flex items-center gap-2"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4 shrink-0"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden
          >
            <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
          </svg>
          GitHub
        </a>
      </footer>
    </nav>
  );
};
