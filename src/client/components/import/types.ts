export type ImportService = "goodreads" | "storygraph" | "hardcover";

export type ImportStage = "initializing" | "searching" | "uploading" | "complete" | "error";

export type ImportBookSuccess = {
  hiveId: string;
  title: string;
  authors: string;
  coverImage?: string;
  status?: string;
  finishedAt?: string;
  stars?: number;
  review?: string;
  alreadyExists?: boolean;
  reviewBackfilled?: boolean;
  readingRepaired?: boolean;
  updatedFromGoodreads?: boolean;
};

export type ImportBookFailure = {
  canMatch?: boolean;
  rowNumber?: number;
  reviewCid?: string;
  targetTitle?: string;
  targetAuthors?: string;
  edition?: string;
  hiveId?: string;
  title: string;
  author: string;
  // optional source fields for better matching
  isbn10?: string;
  isbn13?: string;
  owned?: boolean;
  status?: string;
  finishedAt?: string;
  stars?: number;
  review?: string;
  reason?: string;
};

export type ImportEventBase = {
  event:
    | "import-start"
    | "upload-start"
    | "book-load"
    | "book-upload"
    | "book-failed"
    | "import-error"
    | "import-complete";
  stage?: ImportStage;
  stageProgress?: {
    current?: number | string;
    total?: number | string;
    message?: string;
  };
  id?: number;
};

export type BookLoadEvent = ImportEventBase & {
  event: "book-load";
  title: string;
  author: string;
};

export type BookFailedEvent = ImportEventBase & {
  event: "book-failed";
  failedBook: ImportBookFailure;
};

export type BookUploadEvent = ImportEventBase & {
  event: "book-upload";
  processed: number;
  total: number;
  uploaded: number;
  book: ImportBookSuccess;
};

export type ImportStartEvent = ImportEventBase & { event: "import-start" };
export type UploadStartEvent = ImportEventBase & {
  event: "upload-start";
  stageProgress: { current: number; total: number; message: string };
};
export type ImportCompleteEvent = ImportEventBase & {
  reviewsBackfilled?: number;
  readingsRepaired?: number;
  updatedFromGoodreads?: number;
  event: "import-complete";
  stageProgress: { current: number; total: number; message: string };
  failedBooks?: ImportBookFailure[];
  failedBookDetails?: ImportBookFailure[];
};

export type ImportErrorEvent = ImportEventBase & {
  event: "import-error";
  error: string;
  code?: "rate_limited";
  retryAt?: number;
};

export type ImportEvent =
  | ImportStartEvent
  | UploadStartEvent
  | BookLoadEvent
  | BookUploadEvent
  | BookFailedEvent
  | ImportErrorEvent
  | ImportCompleteEvent;

export type ImportRow =
  | ({ success: true } & ImportBookSuccess)
  | ({ success: false } & ImportBookFailure);
