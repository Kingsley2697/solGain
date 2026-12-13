import { NextResponse } from "next/server";
import { hasSupabaseServiceRole } from "@/lib/supabase-server";

export function GET() {
  return NextResponse.json({
    status: "ok",
    services: {
      marketData: Boolean(process.env.BIRDEYE_API_KEY),
      portfolioData: Boolean(process.env.HELIUS_API_KEY),
      swaps: Boolean(process.env.JUPITER_API_KEY),
      watchlistSync: hasSupabaseServiceRole(),
      alerts: Boolean(hasSupabaseServiceRole() && process.env.ALERT_ENCRYPTION_KEY && (process.env.CRON_SECRET || process.env.ALERT_CRON_SECRET)),
      browserPush: Boolean(process.env.VAPID_SUBJECT && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
    },
  }, { headers: { "Cache-Control": "no-store" } });
}
