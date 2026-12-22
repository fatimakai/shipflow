/**
 * Import this before anything that imports AppModule. It makes the process look
 * like the public demo with guest sessions switched on, so that the real
 * environment validation runs against that profile. The values are placeholders
 * for this test process only; none is a credential.
 */
const publicDemoTestEnvironment: Record<string, string> = {
  DEPLOYMENT_PROFILE: 'public-demo',
  DEMO_GUEST_ENABLED: 'true',
  EMAIL_PROVIDER: 'log',
  FILE_STORAGE_PROVIDER: 'local',
  FILE_MALWARE_SCAN_ENABLED: 'false',
  GOOGLE_CLIENT_ID: 'e2e-placeholder-google-client-id',
  GOOGLE_CLIENT_SECRET: 'e2e-placeholder-google-client-secret',
  GOOGLE_CALLBACK_URL: 'https://example.test/api/v1/auth/oauth/google/callback',
  GITHUB_CLIENT_ID: 'e2e-placeholder-github-client-id',
  GITHUB_CLIENT_SECRET: 'e2e-placeholder-github-client-secret',
  GITHUB_CALLBACK_URL: 'https://example.test/api/v1/auth/oauth/github/callback',
  // The route enumeration sends more requests than the default per-IP limit.
  RATE_LIMIT_MAX: '10000',
  // No AI call can be reached by a guest, and none is made by these tests.
  AI_ENABLED: 'false',
};

Object.assign(process.env, publicDemoTestEnvironment);
