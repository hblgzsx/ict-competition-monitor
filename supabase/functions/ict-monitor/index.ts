import { serveMonitor } from "./server.mjs";

const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
Deno.serve(serveMonitor({
  projectUrl: Deno.env.get("SUPABASE_URL") ?? "",
  serviceKey: Deno.env.get("ICT_DATABASE_KEY") ?? secretKeys.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  cronSecret: Deno.env.get("ICT_CRON_SECRET") ?? "",
  standbyToken: Deno.env.get("ICT_STANDBY_TOKEN") ?? "",
}));
