export interface Env {
  DB: D1Database;
  RESTORE_DB: D1Database;
  /** Optional: R2 file storage. Without it, document uploads and cloud backups are switched off (free tier). */
  FILES?: R2Bucket;
  BACKUPS?: R2Bucket;
  ASSETS: Fetcher;
  APP_ENV: "development" | "production";
  APP_ORIGIN: string;
  EMAIL_FROM: string;
  WEBSITE_ORIGINS: string;
  // secrets
  PASSWORD_PEPPER: string;
  BACKUP_ENCRYPTION_KEY: string;
  RESEND_API_KEY?: string;
  WEBSITE_API_KEY?: string;
}
