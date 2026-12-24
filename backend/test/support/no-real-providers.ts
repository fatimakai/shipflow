/**
 * Runs before every e2e file. A developer's `.env` may hold a real AI key and
 * model names; values already in the process environment win over that file, so
 * blanking them here means no test can reach a real provider. Tests that need a
 * provider override the injection token with a fake.
 */
Object.assign(process.env, {
  OPENAI_API_KEY: '',
  AI_API_KEY: '',
  AI_EMBEDDING_MODEL: '',
});
