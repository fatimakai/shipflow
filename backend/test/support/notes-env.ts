/**
 * Import before AppModule. Standard profile with AI switched off (notes must
 * work anyway) and limits low enough to reach in a test.
 */
Object.assign(process.env, {
  DEPLOYMENT_PROFILE: 'standard',
  AI_ENABLED: 'false',
  NOTES_MAX_PER_ORG: '4',
  NOTES_MAX_TOTAL_BODY_CHARS_PER_ORG: '40000',
  RATE_LIMIT_MAX: '10000',
});
