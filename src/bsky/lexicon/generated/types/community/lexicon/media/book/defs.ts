import type {} from "@atcute/lexicons";
import * as v from "@atcute/lexicons/validations";

const _contributorSchema = /*#__PURE__*/ v.object({
  $type: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.literal("community.lexicon.media.book.defs#contributor"),
  ),
  /**
   * The contributor's name as it should be displayed, preserving the supplied name order. Used for display and human disambiguation; identifiers are the matching mechanism.
   * @minLength 1
   */
  displayName: /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [
    /*#__PURE__*/ v.stringLength(1),
  ]),
  /**
   * Identifiers denoting this contributor in global or provider namespaces, compared exactly by issuer and value.
   */
  get identifiers() {
    return /*#__PURE__*/ v.optional(/*#__PURE__*/ v.array(identifierSchema));
  },
  /**
   * Optional name in filing or sorting order, when known, such as Le Guin, Ursula K. May be identical to displayName where the name is already in that order. Consumers should not infer this field by rearranging displayName.
   * @minLength 1
   */
  nameInverted: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
  ),
  /**
   * Optional enrichment reference. The target record type is deliberately unspecified; resolving it is never required for display.
   */
  ref: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.resourceUriString()),
  /**
   * Nature of the contribution, stored as an ONIX Codelist 17 code. The code-to-role mapping is at https://ns.editeur.org/onix/en/17. For example, A01 means author, B06 translator, and E03 narrator. Known values include all 124 codes from Issue 75. If omitted, A01 (author) is assumed. Additional values remain permitted.
   * @default "A01"
   */
  role: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.string<
      | "A01"
      | "A02"
      | "A03"
      | "A04"
      | "A05"
      | "A06"
      | "A07"
      | "A08"
      | "A09"
      | "A10"
      | "A11"
      | "A12"
      | "A13"
      | "A14"
      | "A15"
      | "A16"
      | "A17"
      | "A18"
      | "A19"
      | "A20"
      | "A21"
      | "A22"
      | "A23"
      | "A24"
      | "A25"
      | "A26"
      | "A27"
      | "A28"
      | "A29"
      | "A30"
      | "A31"
      | "A32"
      | "A33"
      | "A34"
      | "A35"
      | "A36"
      | "A37"
      | "A38"
      | "A39"
      | "A40"
      | "A41"
      | "A42"
      | "A43"
      | "A44"
      | "A45"
      | "A46"
      | "A47"
      | "A48"
      | "A49"
      | "A50"
      | "A51"
      | "A52"
      | "A56"
      | "A99"
      | "B01"
      | "B02"
      | "B03"
      | "B04"
      | "B05"
      | "B06"
      | "B07"
      | "B08"
      | "B09"
      | "B10"
      | "B11"
      | "B12"
      | "B13"
      | "B14"
      | "B15"
      | "B16"
      | "B17"
      | "B18"
      | "B19"
      | "B20"
      | "B21"
      | "B22"
      | "B23"
      | "B24"
      | "B25"
      | "B26"
      | "B27"
      | "B28"
      | "B29"
      | "B30"
      | "B31"
      | "B32"
      | "B33"
      | "B34"
      | "B35"
      | "B36"
      | "B99"
      | "C01"
      | "C02"
      | "C03"
      | "C04"
      | "C99"
      | "D01"
      | "D02"
      | "D03"
      | "D04"
      | "D99"
      | "E01"
      | "E02"
      | "E03"
      | "E04"
      | "E05"
      | "E06"
      | "E07"
      | "E08"
      | "E09"
      | "E10"
      | "E11"
      | "E99"
      | "F01"
      | "F02"
      | "F99"
      | "Z01"
      | "Z02"
      | "Z03"
      | "Z04"
      | "Z05"
      | "Z06"
      | "Z98"
      | "Z99"
      | (string & {})
    >(),
    "A01",
  ),
});
const _editionSchema = /*#__PURE__*/ v.object({
  $type: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.literal("community.lexicon.media.book.defs#edition"),
  ),
  /**
   * Edition statement, such as 2nd revised or Abridged.
   */
  bookEdition: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
  /**
   * Total chapter count, when known. This is an extent, not the reader's progress or a table of contents.
   * @minimum 0
   */
  chapters: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.integer()),
  /**
   * Contributors credited on the edition. May be empty for anonymous or unknown contributions.
   */
  get contributors() {
    return /*#__PURE__*/ v.array(contributorSchema);
  },
  /**
   * Optional cover image, strongly recommended when storing in a repository. The blob must belong to the repository containing the record, including when embedded in a review. May coexist with coverUrl.
   * @accept image/*
   */
  cover: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.blob(), [/*#__PURE__*/ v.blobAccept(["image/*"])]),
  ),
  /**
   * Optional cover image URL, useful for API responses and providers without repository storage. May coexist with cover; a URL alone does not preserve image bytes in the user's repository.
   */
  coverUrl: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.genericUriString()),
  /**
   * Time this edition record or snapshot was created, not its publication date.
   */
  createdAt: /*#__PURE__*/ v.datetimeString(),
  /**
   * Description of the edition.
   */
  description: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
  /**
   * Total audio duration in whole seconds, when known.
   * @minimum 0
   */
  durationSeconds: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.integer()),
  /**
   * Medium of the edition. Additional values are permitted; clients should provide a fallback for unrecognized formats.
   */
  format: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.string<"audio" | "ebook" | "physical" | (string & {})>(),
  ),
  /**
   * Known identifiers for this edition, including provider grouping identifiers. Include the writing provider's identifier where available.
   * @minLength 1
   */
  get identifiers() {
    return /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.array(identifierSchema), [
      /*#__PURE__*/ v.arrayLength(1),
    ]);
  },
  /**
   * Language of the edition as a BCP 47 language tag.
   */
  language: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.languageCodeString()),
  /**
   * Total page count for print or ebook editions, when known.
   * @minimum 0
   */
  pages: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.integer()),
  /**
   * Publication date in ISO 8601 format at its known precision: YYYY, YYYY-MM, or YYYY-MM-DD. Preserve available precision without inventing a month or day. Applications must validate the date; this is not a datetime.
   * @minLength 4
   * @maxLength 10
   */
  publishedDate: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(4, 10)]),
  ),
  get publisher() {
    return /*#__PURE__*/ v.optional(publisherSchema);
  },
  get series() {
    return /*#__PURE__*/ v.optional(seriesSchema);
  },
  /**
   * Subtitle of the edition.
   */
  subtitle: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
  /**
   * Title of the edition.
   * @minLength 1
   */
  title: /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
});
const _editionRefSchema = /*#__PURE__*/ v.object({
  $type: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.literal("community.lexicon.media.book.defs#editionRef"),
  ),
  /**
   * Contributors credited on the edition. May be empty for anonymous or unknown contributions.
   */
  get contributors() {
    return /*#__PURE__*/ v.array(contributorSchema);
  },
  /**
   * Optional cover image, strongly recommended when storing in a repository. The blob must belong to the repository containing the record, including when embedded in a review. May coexist with coverUrl.
   * @accept image/*
   */
  cover: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.blob(), [/*#__PURE__*/ v.blobAccept(["image/*"])]),
  ),
  /**
   * Optional cover image URL, useful for API responses and providers without repository storage. May coexist with cover; a URL alone does not preserve image bytes in the user's repository.
   */
  coverUrl: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.genericUriString()),
  /**
   * Known identifiers for this edition, including provider grouping identifiers. Include the writing provider's identifier where available.
   * @minLength 1
   */
  get identifiers() {
    return /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.array(identifierSchema), [
      /*#__PURE__*/ v.arrayLength(1),
    ]);
  },
  /**
   * Title of the edition.
   * @minLength 1
   */
  title: /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
});
const _editionResultsSchema = /*#__PURE__*/ v.object({
  $type: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.literal("community.lexicon.media.book.defs#editionResults"),
  ),
  /**
   * Whether more matching editions remain after this page. Must be false for an empty page.
   */
  hasMore: /*#__PURE__*/ v.boolean(),
  /**
   * Full edition views in provider-defined relevance order, with URL-only covers. Preserve known identifiers, including the provider's identifiers; do not reduce them to only those supplied in the request.
   */
  get items() {
    return /*#__PURE__*/ v.array(editionViewSchema);
  },
  /**
   * Optional total number of matching editions before pagination, not the size of this page. Omit if not known.
   * @minimum 0
   */
  total: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.integer()),
});
const _editionViewSchema = /*#__PURE__*/ v.object({
  $type: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.literal("community.lexicon.media.book.defs#editionView"),
  ),
  /**
   * Edition statement, such as 2nd revised or Abridged.
   */
  bookEdition: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
  /**
   * Total chapter count, when known. This is an extent, not the reader's progress or a table of contents.
   * @minimum 0
   */
  chapters: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.integer()),
  /**
   * Contributors credited on the edition. May be empty for anonymous or unknown contributions.
   */
  get contributors() {
    return /*#__PURE__*/ v.array(contributorSchema);
  },
  /**
   * Optional directly retrievable cover image URL. May point to a CDN, image service, or a blob download endpoint including the repository and blob identifiers needed to fetch it. No separate cover or coverDid is supplied.
   */
  coverUrl: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.genericUriString()),
  /**
   * Time this edition record or snapshot was created, not its publication date.
   */
  createdAt: /*#__PURE__*/ v.datetimeString(),
  /**
   * Description of the edition.
   */
  description: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
  /**
   * Total audio duration in whole seconds, when known.
   * @minimum 0
   */
  durationSeconds: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.integer()),
  /**
   * Medium of the edition. Additional values are permitted; clients should provide a fallback for unrecognized formats.
   */
  format: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.string<"audio" | "ebook" | "physical" | (string & {})>(),
  ),
  /**
   * Known identifiers for this edition, including provider grouping identifiers. Include the writing provider's identifier where available.
   * @minLength 1
   */
  get identifiers() {
    return /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.array(identifierSchema), [
      /*#__PURE__*/ v.arrayLength(1),
    ]);
  },
  /**
   * Language of the edition as a BCP 47 language tag.
   */
  language: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.languageCodeString()),
  /**
   * Total page count for print or ebook editions, when known.
   * @minimum 0
   */
  pages: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.integer()),
  /**
   * Publication date in ISO 8601 format at its known precision: YYYY, YYYY-MM, or YYYY-MM-DD. Preserve available precision without inventing a month or day. Applications must validate the date; this is not a datetime.
   * @minLength 4
   * @maxLength 10
   */
  publishedDate: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(4, 10)]),
  ),
  get publisher() {
    return /*#__PURE__*/ v.optional(publisherSchema);
  },
  get series() {
    return /*#__PURE__*/ v.optional(seriesSchema);
  },
  /**
   * Subtitle of the edition.
   */
  subtitle: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.string()),
  /**
   * Title of the edition.
   * @minLength 1
   */
  title: /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
});
const _identifierSchema = /*#__PURE__*/ v.object({
  $type: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.literal("community.lexicon.media.book.defs#identifier"),
  ),
  /**
   * Identifier namespace: a well-known global scheme token or a provider domain. Providers may use subdomains to distinguish namespaces. Compare this string exactly. Writers use lowercase global tokens and lowercase ASCII provider domains (IDNA A-labels for internationalized domains), without a scheme, path, or trailing dot.
   * @minLength 1
   */
  issuer: /*#__PURE__*/ v.constrain(
    /*#__PURE__*/ v.string<"asin" | "doi" | "isbn13" | "issn" | "lccn" | "oclc" | (string & {})>(),
    [/*#__PURE__*/ v.stringLength(1)],
  ),
  /**
   * Optional canonical URL within the namespace, for display and reference only; never part of identifier comparison.
   */
  url: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.genericUriString()),
  /**
   * Opaque identifier in its namespace's canonical form, defined in the proposal's identifier writing table. For isbn13, write hyphenless ISBN-13, converting ISBN-10 on write. Matching compares issuer and value exactly without parsing or normalization.
   * @minLength 1
   */
  value: /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
});
const _publisherSchema = /*#__PURE__*/ v.object({
  $type: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.literal("community.lexicon.media.book.defs#publisher"),
  ),
  /**
   * Identifiers denoting this publisher in global or provider namespaces, compared exactly by issuer and value.
   */
  get identifiers() {
    return /*#__PURE__*/ v.optional(/*#__PURE__*/ v.array(identifierSchema));
  },
  /**
   * Publisher name.
   * @minLength 1
   */
  name: /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
});
const _seriesSchema = /*#__PURE__*/ v.object({
  $type: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.literal("community.lexicon.media.book.defs#series"),
  ),
  /**
   * Human-readable position label preserving forms such as Vol. VI.
   * @minLength 1
   */
  display: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
  ),
  /**
   * Name of the series.
   * @minLength 1
   */
  name: /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
  /**
   * Numeric position within the series, stored as a decimal string such as 6, 1.5, or 0.5. Sort numerically, not lexicographically. Applications must validate the numeric representation.
   * @minLength 1
   */
  position: /*#__PURE__*/ v.optional(
    /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
  ),
});
type contributor$schematype = typeof _contributorSchema;
type edition$schematype = typeof _editionSchema;
type editionRef$schematype = typeof _editionRefSchema;
type editionResults$schematype = typeof _editionResultsSchema;
type editionView$schematype = typeof _editionViewSchema;
type identifier$schematype = typeof _identifierSchema;
type publisher$schematype = typeof _publisherSchema;
type series$schematype = typeof _seriesSchema;

export interface contributorSchema extends contributor$schematype {}

export interface editionSchema extends edition$schematype {}

export interface editionRefSchema extends editionRef$schematype {}

export interface editionResultsSchema extends editionResults$schematype {}

export interface editionViewSchema extends editionView$schematype {}

export interface identifierSchema extends identifier$schematype {}

export interface publisherSchema extends publisher$schematype {}

export interface seriesSchema extends series$schematype {}
export const contributorSchema = _contributorSchema as contributorSchema;
export const editionSchema = _editionSchema as editionSchema;
export const editionRefSchema = _editionRefSchema as editionRefSchema;
export const editionResultsSchema = _editionResultsSchema as editionResultsSchema;
export const editionViewSchema = _editionViewSchema as editionViewSchema;
export const identifierSchema = _identifierSchema as identifierSchema;
export const publisherSchema = _publisherSchema as publisherSchema;
export const seriesSchema = _seriesSchema as seriesSchema;

export interface Contributor extends v.InferInput<typeof contributorSchema> {}

export interface Edition extends v.InferInput<typeof editionSchema> {}

export interface EditionRef extends v.InferInput<typeof editionRefSchema> {}

export interface EditionResults extends v.InferInput<typeof editionResultsSchema> {}

export interface EditionView extends v.InferInput<typeof editionViewSchema> {}

export interface Identifier extends v.InferInput<typeof identifierSchema> {}

export interface Publisher extends v.InferInput<typeof publisherSchema> {}

export interface Series extends v.InferInput<typeof seriesSchema> {}
