import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

export const NEEDED: Record<string, string> = {
  ALPACA_KEY_ID: 'Alpaca paper key ID', ALPACA_SECRET_KEY: 'Alpaca paper secret', GMAIL_ADDRESS: "the system's Gmail address",
  GMAIL_APP_PASSWORD: 'Gmail app password', GEMINI_API_KEY: 'Google Gemini API key', DATABASE_URL: 'Supabase connection string',
  KARTHIK_EMAIL: 'address reports go to', CRON_SECRET: 'made automatically',
};
export const OPTIONAL = ['SEC_CONTACT_EMAIL', 'APP_URL', 'GEMINI_MODEL', 'MAX_AI_USD_PER_DAY'];
export const missing = () => Object.keys(NEEDED).filter((k) => !process.env[k]?.trim());
export function stopIfMissing() {
  const m = missing();
  if (!m.length) return;
  console.log('Still blank in .env.local:\n' + m.map((k) => `  ${k} (${NEEDED[k]})`).join('\n'));
  process.exit(1);
}
