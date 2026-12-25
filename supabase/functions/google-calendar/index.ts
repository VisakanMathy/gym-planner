import { service } from './core.js';
const env = (k: string) => Deno.env.get(k) ?? '';
// Supabase gives functions its newer secret keys as a list; the older single key may be switched off
const secretKey = () => { try { return JSON.parse(env('SUPABASE_SECRET_KEYS')).default || env('SUPABASE_SERVICE_ROLE_KEY'); } catch { return env('SUPABASE_SERVICE_ROLE_KEY'); } };
const s = service({ SUPABASE_URL:env('SUPABASE_URL'), SERVICE_KEY:secretKey(), GOOGLE_CLIENT_ID:env('GOOGLE_CLIENT_ID'), GOOGLE_CLIENT_SECRET:env('GOOGLE_CLIENT_SECRET'),
  INTEGRATIONS_KEY:env('INTEGRATIONS_KEY'), TIMER_KEY:env('TIMER_KEY'), REDIRECTS:env('REDIRECTS') }, fetch);
Deno.serve((req: Request) => s.handle(req));
