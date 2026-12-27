import { Hono } from "hono";
import { expect, mock, test } from "bun:test";
import { LibraryImport } from "./import";

test("CSV input label contains instructions, with import code outside its accessible name", async () => {
  const app = new Hono();
  app.get("/", (c) => c.html(<LibraryImport />));
  const html = await (await app.request("/")).text();
  const label = html.match(/<label\b[^>]*id="import-controls"[\s\S]*?<\/label>/)?.[0];
  expect(label).toContain('id="import-file"');
  expect(label).toContain("Choose my book list");
  expect(html).toContain("Export Library");
  expect(html).toContain("My Books → Import and export");
  expect(html.split('id="goodreads-options"')[0]).toContain("leaves out start dates");
  expect(html).toContain("Downloads");
  expect(label).not.toContain("<script");
  expect(label).not.toContain("dispatchImportEvent");
  expect(html).toContain("dispatchImportEvent");
  const services = [...html.matchAll(/<input\b[^>]*name="import-service"[^>]*>/g)].map(
    (match) => match[0],
  );
  expect(services).toHaveLength(3);
  const selected = services.filter((input) => /\schecked(?:[\s=>])/.test(input));
  expect(selected).toHaveLength(1);
  expect(selected[0]).toContain('value="goodreads"');
  expect(services.join("")).not.toContain("defaultChecked");
});

// Execute the rendered inline script so tests exercise the same handlers browsers receive.
async function importControlHarness(
  service: string | null = "goodreads",
  responseBody: string | (() => Response) = 'data: {"event":"import-complete"}\n\n',
) {
  class Element {
    listeners = new Map<string, (event: any) => unknown>();
    classList = {
      add: () => {},
      remove: () => {},
      contains: () => false,
    };
    dataset: Record<string, string> = {};
    textContent = "";
    value = "goodreads";
    checked = false;
    files: File[] = [];
    clicks = 0;
    addEventListener(type: string, handler: (event: any) => unknown) {
      this.listeners.set(type, handler);
    }
    dispatchEvent(event: { type: string }) {
      return this.listeners.get(event.type)?.(event);
    }
    click() {
      this.clicks++;
    }
    contains(target: unknown) {
      return target === this;
    }
  }
  const elements = new Map<string, Element>();
  const getElement = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  const requests: { endpoint: string; file: File }[] = [];
  const modes: FormDataEntryValue[] = [];
  const events: any[] = [];
  const app = new Hono();
  app.get("/", (c) => c.html(<LibraryImport />));
  const html = await (await app.request("/")).text();
  const script = html.match(/<script\b[^>]*>([\s\S]*?)<\/script>/)?.[1];
  expect(script).toBeDefined();
  // Execute only our own rendered script; no external source enters this harness.
  // oxlint-disable-next-line typescript/no-implied-eval
  new Function("document", "window", "localStorage", "fetch", "Node", script!)(
    {
      getElementById: getElement,
      querySelectorAll: () => [getElement("service")],
      querySelector: () =>
        service === null ? null : Object.assign(getElement("service"), { value: service }),
      addEventListener: (_type: string, handler: () => void) => handler(),
    },
    { dispatchEvent: (event: CustomEvent) => events.push(event.detail) },
    { removeItem: () => {} },
    async (endpoint: string, options: { body: FormData }) => {
      requests.push({ endpoint, file: options.body.get("export") as File });
      modes.push(...options.body.getAll("preferGoodreads"));
      return typeof responseBody === "function" ? responseBody() : new Response(responseBody);
    },
    Element,
  );
  return { getElement, requests, events, modes };
}

test("Goodreads replacement is opt-in for one upload only", async () => {
  for (const service of ["goodreads", "storygraph", "hardcover"]) {
    const { getElement, modes } = await importControlHarness(service);
    const input = getElement("import-file");
    input.files = [new File(["Title,Author"], "export.csv")];
    await input.dispatchEvent(new Event("change"));
    expect(modes).toEqual([]);
    getElement("prefer-goodreads").checked = true;
    await input.dispatchEvent(new Event("change"));
    await input.dispatchEvent(new Event("change"));
    expect(modes).toEqual(service === "goodreads" ? ["true"] : []);
  }
});

test("import control activates the picker once for Enter and Space and ignores other keys", async () => {
  const { getElement } = await importControlHarness();
  const controls = getElement("import-controls");
  let prevented = 0;
  for (const [key, repeat] of [
    ["Enter", false],
    [" ", false],
    ["Enter", true],
    ["Tab", false],
  ] as const) {
    controls.dispatchEvent({
      type: "keydown",
      key,
      repeat,
      preventDefault: () => prevented++,
    } as any);
  }
  expect(getElement("import-file").clicks).toBe(2);
  expect(prevented).toBe(3);
});

test.each([
  "",
  "event: keepalive\ndata: \n\n",
  'data: {"event":"import-error","stage":"uploading","error":"partial"}\n\n',
])("clean EOF without terminal event stops import progress: %s", async (body) => {
  const { getElement, events } = await importControlHarness("goodreads", body);
  const input = getElement("import-file");
  input.files = [new File(["Title,Author"], "export.csv")];
  await input.dispatchEvent(new Event("change"));
  expect(events.at(-1)).toMatchObject({ event: "import-error", stage: "error" });
  expect(input.value).toBe("");
  // The terminal cleanup permits another import attempt.
  await input.dispatchEvent(new Event("change"));
  expect(events.filter((event) => event.event === "import-start")).toHaveLength(2);
});

test.each([
  'data: {"event":"import-complete"}',
  'data: {"event":"import-error","stage":"error","error":"failed"}\n\n',
])("terminal event before EOF does not emit a spurious failure: %s", async (body) => {
  const { getElement, events } = await importControlHarness("goodreads", body);
  const input = getElement("import-file");
  input.files = [new File(["Title,Author"], "export.csv")];
  await input.dispatchEvent(new Event("change"));
  expect(events).toHaveLength(2);
  expect(events[1]).toMatchObject(JSON.parse(body.slice(6).trim()));
});

test.each(["import-complete", "import-error"])(
  "stops reading after %s, ignores trailing events, and observes cancellation rejection",
  async (terminal) => {
    const read = mock(async () => {
      if (read.mock.calls.length > 1) throw new Error("trailing transport failure");
      return {
        done: false as const,
        value:
          `data: ${JSON.stringify({ event: terminal, stage: "error", error: "original" })}\n\n` +
          'data: {"event":"import-error","stage":"error","error":"late"}\n\n' +
          'data: {"event":"book-load","title":"late"}\n\n',
      };
    });
    const cancel = mock(async () => {
      throw new Error("cancellation failed");
    });
    const releaseLock = mock(() => {});
    const { getElement, events } = await importControlHarness("goodreads", () =>
      readerResponse({ read, cancel, releaseLock }),
    );
    const input = getElement("import-file");
    input.files = [new File(["Title,Author"], "export.csv")];
    await input.dispatchEvent(new Event("change"));
    expect(events.map((event) => event.event)).toEqual(["import-start", terminal]);
    expect(events[1].error).toBe("original");
    expect(read).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("");
  },
);

test("completion preserves failed-book details and permits retry without awaiting cancellation", async () => {
  const terminal = {
    event: "import-complete",
    failedBooks: [{ title: "Unmatched" }],
    failedBookDetails: [{ author: "Author" }],
  };
  const read = mock(async () => ({
    done: false as const,
    value: `data: ${JSON.stringify(terminal)}\n\n`,
  }));
  const cancel = mock(() => new Promise<void>(() => {}));
  const releaseLock = mock(() => {});
  const { getElement, events } = await importControlHarness("goodreads", () =>
    readerResponse({ read, cancel, releaseLock }),
  );
  const input = getElement("import-file");
  input.files = [new File(["Title,Author"], "export.csv")];
  await input.dispatchEvent(new Event("change"));
  expect(events.map((event) => event.event)).toEqual([
    "import-start",
    "import-complete",
    "book-failed",
  ]);
  expect(events[2].failedBook).toEqual({ title: "Unmatched", author: "Author" });
  expect(input.value).toBe("");
  await input.dispatchEvent(new Event("change"));
  expect(events.filter((event) => event.event === "import-start")).toHaveLength(2);
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(releaseLock).toHaveBeenCalledTimes(2);
});

test("a read failure before any terminal event still reports one terminal error", async () => {
  const read = mock(async () => {
    throw new Error("transport failure");
  });
  const cancel = mock(async () => {});
  const releaseLock = mock(() => {});
  const { getElement, events } = await importControlHarness("goodreads", () =>
    readerResponse({ read, cancel, releaseLock }),
  );
  const input = getElement("import-file");
  input.files = [new File(["Title,Author"], "export.csv")];
  await input.dispatchEvent(new Event("change"));
  expect(events.map((event) => event.event)).toEqual(["import-start", "import-error"]);
  expect(events[1].stage).toBe("error");
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(releaseLock).toHaveBeenCalledTimes(1);
});

function readerResponse(
  reader: Pick<ReadableStreamDefaultReader<string>, "read" | "cancel" | "releaseLock">,
): Response {
  return {
    ok: true,
    body: { pipeThrough: () => ({ getReader: () => reader }) },
  } as unknown as Response;
}

test("dropping a CSV prevents navigation and imports through the picker change handler", async () => {
  const { getElement, requests, events } = await importControlHarness();
  const controls = getElement("import-controls");
  const file = new File(["Title,Author\nDune,Frank Herbert"], "library.CSV", { type: "" });
  const dataTransfer = { files: [file], dropEffect: "none" };
  let prevented = 0;
  controls.dispatchEvent({
    type: "dragover",
    dataTransfer,
    preventDefault: () => prevented++,
  } as any);
  expect(controls.dataset["dragging"]).toBe("true");
  expect(dataTransfer.dropEffect).toBe("copy");
  controls.dispatchEvent({ type: "drop", dataTransfer, preventDefault: () => prevented++ } as any);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(prevented).toBe(2);
  expect(controls.dataset["dragging"]).toBeUndefined();
  expect(requests).toHaveLength(1);
  expect(requests[0]!.endpoint).toBe("/import/goodreads");
  expect(await requests[0]!.file.text()).toBe(await file.text());
  expect(events.map((event) => event.event)).toEqual(["import-start", "import-complete"]);
});

test("picker and drop reject non-CSV and multiple files before starting an import", async () => {
  const { getElement, requests, events } = await importControlHarness();
  const input = getElement("import-file");
  input.files = [new File(["image"], "cover.png")];
  await input.dispatchEvent(new Event("change"));
  expect(getElement("import-file-error").textContent).toContain("Choose one CSV");
  getElement("import-controls").dispatchEvent({
    type: "drop",
    dataTransfer: { files: [new File([], "one.csv"), new File([], "two.csv")] },
    preventDefault: () => {},
  } as any);
  expect(getElement("import-file-error").textContent).toContain("Choose one CSV");
  expect(requests).toHaveLength(0);
  expect(events).toHaveLength(0);
  input.files = [new File(["Title,Author"], "export.csv")];
  await input.dispatchEvent(new Event("change"));
  expect(getElement("import-file-error").textContent).toBe("");
  expect(requests).toHaveLength(1);
});

test.each([null, "goodreads", "storygraph", "hardcover"])(
  "imports using the selected service or Goodreads fallback: %s",
  async (service) => {
    const { getElement, requests } = await importControlHarness(service);
    const input = getElement("import-file");
    input.files = [new File(["Title,Author"], "export.csv")];
    await input.dispatchEvent(new Event("change"));
    expect(requests[0]?.endpoint).toBe(`/import/${service ?? "goodreads"}`);
  },
);
