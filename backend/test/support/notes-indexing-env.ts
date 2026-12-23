/**
 * Import before AppModule. AI and embeddings on, for suites that replace the
 * providers with fakes. No key is set, so no real provider can be built.
 */
Object.assign(process.env, {
  DEPLOYMENT_PROFILE: 'standard',
  AI_ENABLED: 'true',
  AI_EMBEDDING_MODEL: 'fake-embedder',
  // Left blank, as `.env.example` ships them.
  AI_EMBEDDING_QUERY_TEMPLATE: '',
  AI_EMBEDDING_DOCUMENT_TEMPLATE: '',
  AI_RETRIEVAL_MIN_SIMILARITY: '',
  AI_EMBEDDING_DAILY_TOKEN_LIMIT_PER_ORG: '20000',
  // Below the indexing allowance, to show the two are counted apart.
  AI_DAILY_TOKEN_LIMIT_PER_ORG: '15000',
  AI_GLOBAL_DAILY_REQUEST_LIMIT: '1000000',
  NOTES_MAX_PER_ORG: '200',
  NOTES_MAX_TOTAL_BODY_CHARS_PER_ORG: '1000000',
  RATE_LIMIT_MAX: '10000',
});
