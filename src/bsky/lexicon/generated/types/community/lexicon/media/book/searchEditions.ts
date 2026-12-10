import type {} from "@atcute/lexicons";
import * as v from "@atcute/lexicons/validations";
import type {} from "@atcute/lexicons/ambient";
import * as CommunityLexiconMediaBookDefs from "./defs.js";

const _mainSchema = /*#__PURE__*/ v.procedure("community.lexicon.media.book.searchEditions", {
  params: null,
  input: {
    type: "lex",
    schema: /*#__PURE__*/ v.object({
      /**
       * Author relevance hint, interpreted by the provider.
       * @minLength 1
       */
      author: /*#__PURE__*/ v.optional(
        /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
      ),
      /**
       * Structured identifier relevance hints; search matching and ranking are provider-defined.
       * @minLength 1
       */
      get identifiers() {
        return /*#__PURE__*/ v.optional(
          /*#__PURE__*/ v.constrain(
            /*#__PURE__*/ v.array(CommunityLexiconMediaBookDefs.identifierSchema),
            [/*#__PURE__*/ v.arrayLength(1)],
          ),
        );
      },
      /**
       * Maximum number of editions to return in this page.
       * @minimum 1
       * @maximum 100
       * @default 25
       */
      limit: /*#__PURE__*/ v.optional(
        /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.integer(), [
          /*#__PURE__*/ v.integerRange(1, 100),
        ]),
        25,
      ),
      /**
       * Number of matching editions to skip in the provider's ordered result set.
       * @minimum 0
       * @default 0
       */
      offset: /*#__PURE__*/ v.optional(/*#__PURE__*/ v.integer(), 0),
      /**
       * Broad search text, which may describe a title, contributor, description, or identifier. Matching and ranking are provider-defined.
       * @minLength 1
       */
      q: /*#__PURE__*/ v.optional(
        /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
      ),
      /**
       * Title relevance hint, interpreted by the provider.
       * @minLength 1
       */
      title: /*#__PURE__*/ v.optional(
        /*#__PURE__*/ v.constrain(/*#__PURE__*/ v.string(), [/*#__PURE__*/ v.stringLength(1)]),
      ),
    }),
  },
  output: {
    type: "lex",
    get schema() {
      return CommunityLexiconMediaBookDefs.editionResultsSchema;
    },
  },
});
type main$schematype = typeof _mainSchema;

export interface mainSchema extends main$schematype {}
export const mainSchema = _mainSchema as mainSchema;

export interface $params {}

export interface $input extends v.InferXRPCBodyInput<mainSchema["input"]> {}
export type $output = v.InferXRPCBodyInput<mainSchema["output"]>;
declare module "@atcute/lexicons/ambient" {
  interface XRPCProcedures {
    "community.lexicon.media.book.searchEditions": mainSchema;
  }
}
