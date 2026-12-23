import {
  EnvironmentVariables,
  environmentValidationSchema,
} from './env.validation';

describe('environmentValidationSchema', () => {
  const databaseUrl =
    'postgresql://shipflow:shipflow_local_password@localhost:5432/shipflow?schema=public';
  const jwtSecret = 'a-production-jwt-secret-that-is-at-least-32-characters';
  const twoFactorEncryptionKey = Buffer.alloc(32, 19).toString('base64');
  const productionEmail = {
    EMAIL_PROVIDER: 'resend',
    EMAIL_FROM_ADDRESS: 'no-reply@mail.example.com',
    EMAIL_REPLY_TO: 'support@example.com',
    EMAIL_SUPPORT_ADDRESS: 'support@example.com',
    FRONTEND_URL: 'https://app.example.com',
    RESEND_API_KEY: 're_production_key',
    RESEND_WEBHOOK_SECRET: 'whsec_production_secret',
  };
  const productionBilling = {
    BILLING_PROVIDER: 'stripe',
    STRIPE_SECRET_KEY: 'sk_live_production_key',
    STRIPE_WEBHOOK_SECRET: 'whsec_stripe_production_secret',
    STRIPE_PRO_PRODUCT_ID: 'prod_production',
    STRIPE_PRO_MONTHLY_PRICE_ID: 'price_production_monthly',
    STRIPE_PRO_ANNUAL_PRICE_ID: 'price_production_annual',
    STRIPE_AUTOMATIC_TAX_ENABLED: true,
  };
  const productionStorage = {
    FILE_STORAGE_PROVIDER: 's3',
    FILE_MALWARE_SCAN_ENABLED: true,
    CLAMAV_HOST: 'clamav.internal',
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'r2-access-key',
    AWS_SECRET_ACCESS_KEY: 'r2-secret-key',
    S3_BUCKET: 'shipflow-production-files',
    S3_ENDPOINT: 'https://account-id.r2.cloudflarestorage.com',
  };

  it('coerces values and normalizes a comma-separated CORS allowlist', () => {
    const result = environmentValidationSchema.validate({
      NODE_ENV: 'development',
      PORT: '4000',
      APP_NAME: 'ShipFlow API',
      CORS_ORIGINS: 'http://localhost:5173/, https://app.example.com',
      SWAGGER_ENABLED: 'true',
      DATABASE_URL: databaseUrl,
      DATABASE_POOL_MAX: '20',
      DATABASE_CONNECTION_TIMEOUT_MS: '2500',
    });
    const value = result.value as EnvironmentVariables;

    expect(result.error).toBeUndefined();
    expect(value).toMatchObject({
      PORT: 4000,
      LOG_LEVEL: 'debug',
      CORS_ORIGINS: 'http://localhost:5173,https://app.example.com',
      SWAGGER_ENABLED: true,
      HTTP_BODY_LIMIT_BYTES: 1024 * 1024,
      HTTP_REQUEST_TIMEOUT_MS: 30000,
      HTTP_TRUST_PROXY_HOPS: 0,
      RATE_LIMIT_MAX: 120,
      DATABASE_POOL_MAX: 20,
      DATABASE_CONNECTION_TIMEOUT_MS: 2500,
      DATABASE_STATEMENT_TIMEOUT_MS: 15000,
      DATABASE_SLOW_QUERY_MS: 500,
    });
  });

  it('keeps guest sessions off by default with bounded limits', () => {
    const base = {
      NODE_ENV: 'development',
      CORS_ORIGINS: 'http://localhost:5173',
      DATABASE_URL: databaseUrl,
    };
    const defaults = environmentValidationSchema.validate(base);

    expect(defaults.error).toBeUndefined();
    expect(defaults.value).toMatchObject({
      DEMO_GUEST_ENABLED: false,
      DEMO_GUEST_TOKEN_TTL_SECONDS: 1800,
      DEMO_GUEST_DAILY_SESSION_LIMIT: 300,
    });
    expect(
      environmentValidationSchema.validate({
        ...base,
        DEMO_GUEST_TOKEN_TTL_SECONDS: 59,
      }).error?.message,
    ).toContain('DEMO_GUEST_TOKEN_TTL_SECONDS');
    expect(
      environmentValidationSchema.validate({
        ...base,
        DEMO_GUEST_TOKEN_TTL_SECONDS: 3601,
      }).error?.message,
    ).toContain('DEMO_GUEST_TOKEN_TTL_SECONDS');
  });

  it('rejects CORS entries that are not HTTP origins', () => {
    const { error } = environmentValidationSchema.validate({
      CORS_ORIGINS: 'https://app.example.com/path',
      DATABASE_URL: databaseUrl,
    });

    expect(error?.message).toContain('CORS_ORIGINS');
  });

  it('disables Swagger by default in production', () => {
    const result = environmentValidationSchema.validate({
      NODE_ENV: 'production',
      DATABASE_URL: databaseUrl,
      JWT_ACCESS_SECRET: jwtSecret,
      ...productionEmail,
      ...productionBilling,
      ...productionStorage,
      TWO_FACTOR_ENCRYPTION_KEY: twoFactorEncryptionKey,
    });
    const value = result.value as EnvironmentVariables;

    expect(result.error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe(false);
  });

  it('requires a PostgreSQL connection URL', () => {
    const { error } = environmentValidationSchema.validate({
      DATABASE_URL: 'https://example.com/database',
    });

    expect(error?.message).toContain('DATABASE_URL');
  });

  it('rejects unsafe HTTP and database timeout values', () => {
    const { error } = environmentValidationSchema.validate(
      {
        DATABASE_URL: databaseUrl,
        HTTP_BODY_LIMIT_BYTES: 100,
        HTTP_TRUST_PROXY_HOPS: 20,
        DATABASE_STATEMENT_TIMEOUT_MS: 100,
      },
      { abortEarly: false },
    );

    expect(error?.message).toContain('HTTP_BODY_LIMIT_BYTES');
    expect(error?.message).toContain('HTTP_TRUST_PROXY_HOPS');
    expect(error?.message).toContain('DATABASE_STATEMENT_TIMEOUT_MS');
  });

  it('requires a strong explicit JWT secret in production', () => {
    const { error } = environmentValidationSchema.validate({
      NODE_ENV: 'production',
      DATABASE_URL: databaseUrl,
      JWT_ACCESS_SECRET: 'too-short',
    });

    expect(error?.message).toContain('JWT_ACCESS_SECRET');
  });

  it('defaults 2FA settings locally and requires a 32-byte key in production', () => {
    const development = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
    });
    const missingProductionKey = environmentValidationSchema.validate({
      NODE_ENV: 'production',
      DATABASE_URL: databaseUrl,
      JWT_ACCESS_SECRET: jwtSecret,
      ...productionEmail,
      ...productionBilling,
      ...productionStorage,
    });
    const malformedKey = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      TWO_FACTOR_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64'),
    });

    expect(development.error).toBeUndefined();
    expect(development.value).toMatchObject({
      TWO_FACTOR_ISSUER: 'ShipFlow',
      TWO_FACTOR_ENCRYPTION_KEY_VERSION: 1,
    });
    expect(
      Buffer.from(
        (development.value as EnvironmentVariables).TWO_FACTOR_ENCRYPTION_KEY,
        'base64',
      ),
    ).toHaveLength(32);
    expect(missingProductionKey.error?.message).toContain(
      'TWO_FACTOR_ENCRYPTION_KEY',
    );
    expect(malformedKey.error?.message).toContain('TWO_FACTOR_ENCRYPTION_KEY');
  });

  it('requires Resend and HTTPS account links in production', () => {
    const { error } = environmentValidationSchema.validate(
      {
        NODE_ENV: 'production',
        DATABASE_URL: databaseUrl,
        JWT_ACCESS_SECRET: jwtSecret,
        EMAIL_PROVIDER: 'log',
        FRONTEND_URL: 'http://app.example.com',
      },
      { abortEarly: false },
    );

    expect(error?.message).toContain('FRONTEND_URL');
    expect(error?.message).toContain('EMAIL_PROVIDER');
  });

  it('uses the capture adapter by default in tests', () => {
    const result = environmentValidationSchema.validate({
      NODE_ENV: 'test',
      DATABASE_URL: databaseUrl,
    });

    expect(result.error).toBeUndefined();
    expect((result.value as EnvironmentVariables).EMAIL_PROVIDER).toBe(
      'capture',
    );
    expect((result.value as EnvironmentVariables).FILE_STORAGE_PROVIDER).toBe(
      'local',
    );
  });

  it('requires Stripe credentials, prices, and automatic tax in production', () => {
    const { error } = environmentValidationSchema.validate(
      {
        NODE_ENV: 'production',
        DATABASE_URL: databaseUrl,
        JWT_ACCESS_SECRET: jwtSecret,
        ...productionEmail,
        BILLING_PROVIDER: 'stub',
        STRIPE_AUTOMATIC_TAX_ENABLED: false,
      },
      { abortEarly: false },
    );

    expect(error?.message).toContain('BILLING_PROVIDER');
    expect(error?.message).toContain('STRIPE_AUTOMATIC_TAX_ENABLED');
  });

  it('requires explicit sender and support addresses in production', () => {
    const { error } = environmentValidationSchema.validate(
      {
        NODE_ENV: 'production',
        DATABASE_URL: databaseUrl,
        JWT_ACCESS_SECRET: jwtSecret,
        EMAIL_PROVIDER: 'resend',
        FRONTEND_URL: 'https://app.example.com',
        RESEND_API_KEY: 're_production_key',
        RESEND_WEBHOOK_SECRET: 'whsec_production_secret',
        ...productionStorage,
      },
      { abortEarly: false },
    );

    expect(error?.message).toContain('EMAIL_FROM_ADDRESS');
    expect(error?.message).toContain('EMAIL_REPLY_TO');
    expect(error?.message).toContain('EMAIL_SUPPORT_ADDRESS');
  });

  it('requires S3 and malware scanning in production', () => {
    const localResult = environmentValidationSchema.validate(
      {
        NODE_ENV: 'production',
        DATABASE_URL: databaseUrl,
        JWT_ACCESS_SECRET: jwtSecret,
        ...productionEmail,
        ...productionBilling,
        FILE_STORAGE_PROVIDER: 'local',
        FILE_MALWARE_SCAN_ENABLED: false,
      },
      { abortEarly: false },
    );

    expect(localResult.error?.message).toContain('FILE_STORAGE_PROVIDER');

    const scanningResult = environmentValidationSchema.validate(
      {
        NODE_ENV: 'production',
        DATABASE_URL: databaseUrl,
        JWT_ACCESS_SECRET: jwtSecret,
        ...productionEmail,
        ...productionBilling,
        FILE_STORAGE_PROVIDER: 's3',
        FILE_MALWARE_SCAN_ENABLED: false,
        AWS_REGION: 'us-east-1',
        S3_BUCKET: 'shipflow-production-files',
      },
      { abortEarly: false },
    );
    expect(scanningResult.error?.message).toContain(
      'FILE_MALWARE_SCAN_ENABLED',
    );
  });

  it('requires a ClamAV endpoint when malware scanning is enabled', () => {
    const { error } = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      FILE_STORAGE_PROVIDER: 's3',
      FILE_MALWARE_SCAN_ENABLED: true,
      AWS_REGION: 'auto',
      AWS_ACCESS_KEY_ID: 'r2-access-key',
      AWS_SECRET_ACCESS_KEY: 'r2-secret-key',
      S3_BUCKET: 'shipflow-files',
      S3_ENDPOINT: 'https://account-id.r2.cloudflarestorage.com',
    });

    expect(error?.message).toContain('CLAMAV_HOST');
  });

  it('requires OAuth client IDs and secrets in pairs', () => {
    const { error } = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      GOOGLE_CLIENT_ID: 'google-client-id',
    });

    expect(error?.message).toContain('GOOGLE_CLIENT_SECRET');
  });

  it('permits only the explicit no-email, no-files public demo profile', () => {
    const result = environmentValidationSchema.validate({
      NODE_ENV: 'production',
      DEPLOYMENT_PROFILE: 'public-demo',
      DATABASE_URL: databaseUrl,
      JWT_ACCESS_SECRET: jwtSecret,
      TWO_FACTOR_ENCRYPTION_KEY: twoFactorEncryptionKey,
      FRONTEND_URL: 'https://shipflow.pages.dev',
      CORS_ORIGINS: 'https://shipflow.pages.dev',
      EMAIL_PROVIDER: 'log',
      EMAIL_SUPPORT_ADDRESS: 'support@example.com',
      ...productionBilling,
      FILE_STORAGE_PROVIDER: 'local',
      FILE_MALWARE_SCAN_ENABLED: false,
      GOOGLE_CLIENT_ID: 'google-client-id',
      GOOGLE_CLIENT_SECRET: 'google-client-secret',
      GOOGLE_CALLBACK_URL:
        'https://shipflow-api.onrender.com/api/v1/auth/oauth/google/callback',
      GITHUB_CLIENT_ID: 'github-client-id',
      GITHUB_CLIENT_SECRET: 'github-client-secret',
      GITHUB_CALLBACK_URL:
        'https://shipflow-api.onrender.com/api/v1/auth/oauth/github/callback',
    });

    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({
      DEPLOYMENT_PROFILE: 'public-demo',
      EMAIL_PROVIDER: 'log',
      FILE_STORAGE_PROVIDER: 'local',
      FILE_MALWARE_SCAN_ENABLED: false,
    });
  });

  // Only AI_ENABLED is under test, so other profile requirements may fail.
  const aiEnabledFor = (profile: string, value?: string): boolean =>
    (
      environmentValidationSchema.validate(
        {
          DATABASE_URL: databaseUrl,
          DEPLOYMENT_PROFILE: profile,
          ...(value !== undefined && { AI_ENABLED: value }),
        },
        { abortEarly: false },
      ).value as EnvironmentVariables
    ).AI_ENABLED;

  it('keeps AI off by default in the public demo profile only', () => {
    expect(aiEnabledFor('public-demo')).toBe(false);
    expect(aiEnabledFor('public-demo', 'true')).toBe(true);
    expect(aiEnabledFor('standard')).toBe(true);
    expect(aiEnabledFor('standard', 'false')).toBe(false);
  });

  it('defaults and bounds the workspace note limits', () => {
    const defaults = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
    }).value as EnvironmentVariables;
    expect(defaults).toMatchObject({
      NOTES_MAX_PER_ORG: 200,
      NOTES_MAX_TOTAL_BODY_CHARS_PER_ORG: 1000000,
    });

    const { error } = environmentValidationSchema.validate(
      { DATABASE_URL: databaseUrl, NOTES_MAX_PER_ORG: '0' },
      { abortEarly: false },
    );
    expect(error?.message).toContain('NOTES_MAX_PER_ORG');
  });

  it('rejects email delivery or file storage in the public demo profile', () => {
    const { error } = environmentValidationSchema.validate(
      {
        NODE_ENV: 'production',
        DEPLOYMENT_PROFILE: 'public-demo',
        DATABASE_URL: databaseUrl,
        JWT_ACCESS_SECRET: jwtSecret,
        EMAIL_PROVIDER: 'resend',
        FILE_STORAGE_PROVIDER: 's3',
        FILE_MALWARE_SCAN_ENABLED: true,
      },
      { abortEarly: false },
    );

    expect(error?.message).toContain('EMAIL_PROVIDER');
    expect(error?.message).toContain('FILE_STORAGE_PROVIDER');
    expect(error?.message).toContain('FILE_MALWARE_SCAN_ENABLED');
  });

  it('defaults the AI settings and leaves the provider key unset', () => {
    const result = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      OPENAI_API_KEY: '',
    });
    const env = result.value as EnvironmentVariables;

    expect(result.error).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env).toMatchObject({
      AI_REQUEST_TIMEOUT_MS: 60000,
      AI_MAX_OUTPUT_TOKENS: 1024,
      AI_MAX_INPUT_CHARS: 4000,
      AI_DAILY_TOKEN_LIMIT_PER_ORG: 100000,
      AI_ENABLED: true,
      AI_GLOBAL_DAILY_REQUEST_LIMIT: 1000,
    });
  });

  it('defaults AI_PROVIDER to openai and AI_MODEL to OPENAI_MODEL', () => {
    const result = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      OPENAI_MODEL: 'custom-openai-model',
    });
    const env = result.value as EnvironmentVariables;

    expect(result.error).toBeUndefined();
    expect(env.AI_PROVIDER).toBe('openai');
    expect(env.AI_MODEL).toBe('custom-openai-model');
  });

  it('lets AI_MODEL override OPENAI_MODEL', () => {
    const result = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      AI_MODEL: 'override-model',
    });

    expect((result.value as EnvironmentVariables).AI_MODEL).toBe(
      'override-model',
    );
  });

  it('requires a base URL and model for the compatible provider', () => {
    const { error } = environmentValidationSchema.validate(
      { DATABASE_URL: databaseUrl, AI_PROVIDER: 'compatible' },
      { abortEarly: false },
    );

    expect(error?.message).toContain('AI_BASE_URL');
    expect(error?.message).toContain('AI_MODEL');
  });

  it('accepts a fully configured compatible provider', () => {
    const result = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      AI_PROVIDER: 'compatible',
      AI_BASE_URL: 'https://example.invalid/v1',
      AI_API_KEY: 'test-key',
      AI_MODEL: 'free-model',
    });

    expect(result.error).toBeUndefined();
  });

  it('accepts AI_ENABLED=false and a custom global request cap', () => {
    const result = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      AI_ENABLED: 'false',
      AI_GLOBAL_DAILY_REQUEST_LIMIT: '50',
    });
    const env = result.value as EnvironmentVariables;

    expect(result.error).toBeUndefined();
    expect(env.AI_ENABLED).toBe(false);
    expect(env.AI_GLOBAL_DAILY_REQUEST_LIMIT).toBe(50);
  });

  it('rejects an unknown AI_PROVIDER', () => {
    const { error } = environmentValidationSchema.validate({
      DATABASE_URL: databaseUrl,
      AI_PROVIDER: 'other',
    });

    expect(error?.message).toContain('AI_PROVIDER');
  });

  it('rejects out-of-range AI limits', () => {
    const { error } = environmentValidationSchema.validate(
      {
        DATABASE_URL: databaseUrl,
        AI_MAX_OUTPUT_TOKENS: 100000,
        AI_REQUEST_TIMEOUT_MS: 10,
      },
      { abortEarly: false },
    );

    expect(error?.message).toContain('AI_MAX_OUTPUT_TOKENS');
    expect(error?.message).toContain('AI_REQUEST_TIMEOUT_MS');
  });
});
