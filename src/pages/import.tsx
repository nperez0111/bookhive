import { type FC } from "hono/jsx";
import { Script } from "./utils/script";
import { Spinner } from "./components/icons";

export const LibraryImport: FC<{ viewer?: string }> = ({ viewer }) => {
  return (
    <div class="space-y-6">
      {/* Dynamic table mount; hidden until import starts */}
      <div id="import-table" data-viewer={viewer} class="hidden" />

      <div
        id="import-card"
        class="mx-auto max-w-3xl rounded-xl border border-border bg-card p-5 sm:p-8"
      >
        <div>
          <h2 class="mb-2 text-2xl font-semibold">Bring your books to BookHive</h2>
          <p class="mb-5">
            We’ll add the books we recognize. If we’re unsure, we’ll show you one book at a time so
            you can choose a match or skip it.
          </p>

          {/* Service Selection: radio group with visual cards */}
          <div class="mb-6">
            <p class="mb-3 text-lg font-semibold">1. Where do you keep your book list?</p>
            <div class="grid gap-3 sm:grid-cols-3">
              <label class="flex cursor-pointer items-center rounded-lg border border-border px-3 has-checked:border-primary has-checked:bg-primary/10">
                <input
                  type="radio"
                  name="import-service"
                  value="goodreads"
                  class="focus-ring"
                  checked
                />
                <span class="flex min-h-11 items-center px-3 font-medium">Goodreads</span>
              </label>
              <label class="flex cursor-pointer items-center rounded-lg border border-border px-3 has-checked:border-primary has-checked:bg-primary/10">
                <input type="radio" name="import-service" value="storygraph" class="focus-ring" />
                <span class="flex min-h-11 items-center px-3 font-medium">StoryGraph</span>
              </label>
              <label class="flex cursor-pointer items-center rounded-lg border border-border px-3 has-checked:border-primary has-checked:bg-primary/10">
                <input type="radio" name="import-service" value="hardcover" class="focus-ring" />
                <span class="flex min-h-11 items-center px-3 font-medium">Hardcover</span>
              </label>
            </div>
          </div>

          {/* Dynamic Instructions */}
          <h3 class="mb-2 text-lg font-semibold">2. Download a copy of your list</h3>
          <div id="goodreads-instructions" class="mb-6">
            <p>
              <a
                href="https://www.goodreads.com/review/import"
                class="font-semibold underline underline-offset-4"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open Goodreads in a new tab
              </a>{" "}
              and sign in. Select <strong>Export Library</strong>. If you’re starting from the
              Goodreads home page, go to <strong>My Books → Import and export</strong> first. Wait
              for a link called <strong>goodreads_library_export.csv</strong> to appear. Select that
              link to download your list, then come back here.
            </p>
            <p class="mt-3">
              <strong>Reading dates:</strong> We use Date Read as your finish date when it’s
              available. Goodreads leaves out start dates and individual reread dates. Date Added is
              when you shelved the book. You can fill in missing dates in My Books.
            </p>
            <details id="goodreads-options" class="mt-2">
              <summary class="cursor-pointer py-3 font-medium underline">
                Already have books on BookHive?
              </summary>
              <p>
                Leave the box below unchecked to keep your ratings and reviews. We can still fill
                missing reviews and correct reading statuses and dates affected by an earlier
                import.
              </p>
              <label class="mt-4 flex min-h-10 cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  id="prefer-goodreads"
                  autocomplete="off"
                  class="focus-ring mt-1"
                />
                <span>
                  <span class="block font-medium">Use my Goodreads version</span>
                  <span class="block text-sm text-muted-foreground">
                    Replace the status, finish date, rating and review on matching books. An empty
                    date or review clears yours, and an unrated book loses its rating. BookHive
                    keeps your progress, ownership and reread history.
                  </span>
                </span>
              </label>
            </details>
          </div>

          <div id="storygraph-instructions" class="mb-6 hidden">
            <p>
              <a
                href="https://app.thestorygraph.com/user-export"
                class="font-semibold underline underline-offset-4"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open StoryGraph in a new tab
              </a>{" "}
              and sign in. Request an export of your books. When StoryGraph gives you a download
              link, save the file, then come back here.
            </p>
          </div>

          <div id="hardcover-instructions" class="mb-6 hidden">
            <p>
              <a
                href="https://hardcover.app/account/exports"
                class="font-semibold underline underline-offset-4"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open Hardcover in a new tab
              </a>{" "}
              and sign in. Request an export of your books. Choose CSV if asked, download the file,
              then come back here.
            </p>
          </div>

          <h3 class="mb-2 text-lg font-semibold">3. Choose the file you downloaded</h3>
          <p class="mb-3">
            Look in <strong>Downloads</strong> for the newest file ending in <strong>.csv</strong>.
            That’s your book list. You don’t need to open it. Choosing it starts the import.
          </p>
          <p class="mb-4 text-sm text-muted-foreground">
            To troubleshoot imports, BookHive temporarily keeps a private copy of your entire file
            linked to your account, even if the import fails. Remove any private notes you don’t
            want to share before uploading.{" "}
            <a class="underline" href="/privacy-policy">
              Privacy policy
            </a>
          </p>
          {/* File upload: keyboard-accessible picker and drop zone */}
          <label
            id="import-controls"
            class="flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-border bg-muted/30 px-6 py-8 transition-[border-color,background-color,scale] duration-150 hover:border-primary/50 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary data-[dragging=true]:border-primary data-[dragging=true]:bg-primary/5 active:scale-[0.96]"
            role="button"
            tabindex={0}
            aria-describedby="import-file-error"
          >
            <span id="import-label" class="btn btn-primary min-h-11">
              Choose my book list
            </span>
            <span class="mt-2 text-sm">or drag the file here</span>
            <span
              id="importing-label"
              class="hidden items-center gap-2 text-sm font-medium text-foreground"
            >
              Importing...
              <Spinner class="h-4 w-4 animate-spin" />
            </span>
            <input id="import-file" type="file" name="export" accept=".csv" class="hidden" />
          </label>
          <p id="import-file-error" role="alert" class="mt-2 text-sm text-destructive" />
          <Script
            script={(document) => {
              const shareText = encodeURIComponent(
                "I just imported my reading list to BookHive! 📚 https://bookhive.social",
              );

              function dispatchImportEvent(detail: any) {
                window.dispatchEvent(new CustomEvent("bookhive:import-event", { detail }));
                const table = document.getElementById("import-table");
                const importCard = document.getElementById("import-card");
                if (table?.classList.contains("hidden")) {
                  table.classList.remove("hidden");
                  importCard?.classList.add("hidden");
                }
              }

              const radioButtons = document.querySelectorAll(
                'input[name="import-service"]',
              ) as NodeListOf<HTMLInputElement>;
              const goodreadsInstructions = document.getElementById("goodreads-instructions");
              const preferGoodreads = document.getElementById(
                "prefer-goodreads",
              ) as HTMLInputElement | null;
              const storygraphInstructions = document.getElementById("storygraph-instructions");
              const hardcoverInstructions = document.getElementById("hardcover-instructions");
              const options = document.getElementById(
                "goodreads-options",
              ) as HTMLDetailsElement | null;
              options?.addEventListener("toggle", () => {
                if (!options.open && preferGoodreads) preferGoodreads.checked = false;
              });

              function updateSelection() {
                const selectedService = document.querySelector(
                  'input[name="import-service"]:checked',
                ) as HTMLInputElement;
                if (preferGoodreads && selectedService?.value !== "goodreads")
                  preferGoodreads.checked = false;
                if (!selectedService || selectedService.value === "goodreads") {
                  goodreadsInstructions?.classList.remove("hidden");
                  storygraphInstructions?.classList.add("hidden");
                  hardcoverInstructions?.classList.add("hidden");
                } else if (selectedService?.value === "storygraph") {
                  goodreadsInstructions?.classList.add("hidden");
                  storygraphInstructions?.classList.remove("hidden");
                  hardcoverInstructions?.classList.add("hidden");
                } else {
                  goodreadsInstructions?.classList.add("hidden");
                  storygraphInstructions?.classList.add("hidden");
                  hardcoverInstructions?.classList.remove("hidden");
                }
              }

              radioButtons.forEach((radio) => {
                radio.addEventListener("change", updateSelection);
              });
              updateSelection();

              const importFile = document.getElementById("import-file") as HTMLInputElement;
              if (!importFile) throw new Error("Import file not found");
              const importControls = document.getElementById("import-controls");
              const fileError = document.getElementById("import-file-error");
              let importing = false;

              importControls?.addEventListener("keydown", (event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                if (!event.repeat && !importing) importFile.click();
              });
              importControls?.addEventListener("dragover", (event) => {
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = importing ? "none" : "copy";
                if (!importing) importControls.dataset["dragging"] = "true";
              });
              importControls?.addEventListener("dragleave", (event) => {
                if (
                  event.relatedTarget instanceof Node &&
                  importControls.contains(event.relatedTarget)
                ) {
                  return;
                }
                delete importControls.dataset["dragging"];
              });
              importControls?.addEventListener("drop", (event) => {
                event.preventDefault();
                delete importControls.dataset["dragging"];
                if (importing || !event.dataTransfer?.files.length) return;
                importFile.files = event.dataTransfer.files;
                importFile.dispatchEvent(new Event("change", { bubbles: true }));
              });

              importFile.addEventListener("change", async () => {
                if (importing) return;
                const files = importFile.files;
                if (!files?.length) return;
                if (fileError) fileError.textContent = "";
                if (files.length !== 1 || !/\.csv$/i.test(files[0]!.name)) {
                  if (fileError)
                    fileError.textContent =
                      "Choose one CSV file. Look in Downloads for the book list ending in .csv. If it’s missing, repeat step 2.";
                  importFile.value = "";
                  return;
                }
                importing = true;

                const selectedService = document.querySelector(
                  'input[name="import-service"]:checked',
                ) as HTMLInputElement;
                const endpoint =
                  !selectedService || selectedService.value === "goodreads"
                    ? "/import/goodreads"
                    : selectedService?.value === "storygraph"
                      ? "/import/storygraph"
                      : "/import/hardcover";

                const form = new FormData();
                form.append("export", files[0]!);
                if (selectedService?.value === "goodreads" && preferGoodreads?.checked) {
                  form.append("preferGoodreads", "true");
                  preferGoodreads.checked = false;
                }

                // Hide the card immediately and show the import table
                const importCard = document.getElementById("import-card");
                const table = document.getElementById("import-table");
                importCard?.classList.add("hidden");
                table?.classList.remove("hidden");

                dispatchImportEvent({
                  event: "import-start",
                  stageProgress: { message: "Starting import..." },
                });

                let receivedTerminalEvent = false;
                let reader: ReadableStreamDefaultReader<string> | undefined;
                try {
                  const response = await fetch(endpoint, {
                    method: "POST",
                    body: form,
                  });
                  if (!response.ok || !response.body) {
                    throw new Error("Failed to import books");
                  }

                  reader = response.body.pipeThrough(new TextDecoderStream()).getReader();

                  const processEvent = (event: any) => {
                    if (receivedTerminalEvent) return;
                    // Forward book-load events for progress tracking
                    if (event.event === "book-load") {
                      dispatchImportEvent(event);
                    } else if (event.event === "book-upload" && event.title && event.author) {
                      dispatchImportEvent({
                        event: "book-upload",
                        processed: event.processed,
                        total: event.total,
                        uploaded: event.uploaded,
                        stage: event.stage,
                        stageProgress: event.stageProgress,
                        book: {
                          hiveId: event.hiveId || event.book?.hiveId,
                          title: event.title || event.book?.title,
                          authors: event.author || event.book?.authors,
                          coverImage: event.coverImage || event.book?.coverImage,
                          status: event.status || event.book?.status,
                          finishedAt: event.finishedAt || event.book?.finishedAt,
                          stars: event.stars ?? event.book?.stars,
                          review: event.review ?? event.book?.review,
                          alreadyExists: event.alreadyExists ?? event.book?.alreadyExists,
                          reviewBackfilled: event.book?.reviewBackfilled,
                          readingRepaired: event.book?.readingRepaired,
                          updatedFromGoodreads: event.book?.updatedFromGoodreads,
                        },
                      });
                    } else if (event.event === "import-error") {
                      if (event.stage === "error") receivedTerminalEvent = true;
                      dispatchImportEvent(event);
                    } else if (event.event === "import-complete") {
                      receivedTerminalEvent = true;
                      dispatchImportEvent({ ...event, shareText });
                      if (event.failedBooks?.length) {
                        for (let i = 0; i < event.failedBooks.length; i++) {
                          const fb = event.failedBooks[i];
                          const details = event.failedBookDetails?.[i] || {};
                          dispatchImportEvent({
                            event: "book-failed",
                            failedBook: { ...fb, ...details },
                          });
                        }
                      }
                    }
                  };

                  // Parse a single SSE message block per the WHATWG spec,
                  // extracting only the concatenated `data:` field lines.
                  // Ignores `event:`/`id:`/`retry:` fields, comment lines
                  // (starting with `:`), and keepalive blocks with empty
                  // data. Normalizes CRLF/CR line endings.
                  const parseSseMessage = (message: string): string => {
                    const dataLines: string[] = [];
                    for (const rawLine of message.split(/\r\n|\r|\n/)) {
                      // Comment line ("field" is empty) — skip.
                      if (rawLine.startsWith(":")) continue;
                      const colon = rawLine.indexOf(":");
                      const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
                      if (field !== "data") continue;
                      // Value is everything after the colon, minus one leading space if present.
                      let value = colon === -1 ? "" : rawLine.slice(colon + 1);
                      if (value.startsWith(" ")) value = value.slice(1);
                      dataLines.push(value);
                    }
                    return dataLines.join("\n").trim();
                  };

                  let buffer = "";
                  while (!receivedTerminalEvent) {
                    const { value, done } = await reader.read();
                    if (done) {
                      if (buffer.trim()) {
                        const data = parseSseMessage(buffer);
                        if (data) {
                          try {
                            processEvent(JSON.parse(data));
                          } catch (e) {
                            console.error("Failed to parse final SSE message:", e);
                          }
                        }
                      }
                      break;
                    }
                    buffer += value;
                    const messages = buffer.split("\n\n");
                    buffer = messages.pop() || "";
                    for (const message of messages) {
                      if (receivedTerminalEvent) break;
                      if (!message.trim()) continue;
                      const data = parseSseMessage(message);
                      if (!data) continue;
                      try {
                        processEvent(JSON.parse(data));
                      } catch (e) {
                        console.error("Failed to parse SSE message:", e);
                      }
                    }
                  }
                  if (!receivedTerminalEvent) {
                    throw new Error("Import stream ended before completion");
                  }
                } catch (e) {
                  if (!receivedTerminalEvent) {
                    console.error("Stream reading failed:", e);
                    dispatchImportEvent({
                      event: "import-error",
                      stage: "error",
                      error: "An error occurred during import. Please try again.",
                    });
                  }
                } finally {
                  // Cancellation is best effort: a stalled/rejected transport must not hold
                  // the finished UI (or the next import) hostage.
                  if (reader) {
                    try {
                      void reader.cancel().catch(() => {});
                      reader.releaseLock();
                    } catch {}
                  }
                  importing = false;
                  importFile.value = "";
                }
              });
            }}
          />
        </div>
      </div>
    </div>
  );
};
