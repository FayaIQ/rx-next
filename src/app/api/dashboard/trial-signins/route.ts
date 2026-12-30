import { requireAdminApi, isAdminApiError } from "@/lib/api/admin-auth";
import { prisma } from "@/lib/prisma";
import { buildTrialSigninReport, trialSigninCsv } from "@/lib/trial-signin-report";
import type { Prisma } from "@prisma/client";

export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(request: Request) {
  const ctx = await requireAdminApi();
  if (isAdminApiError(ctx)) {
    for (const [key, value] of Object.entries(headers)) ctx.headers.set(key, value);
    return ctx;
  }

  const trialWhere: Prisma.SubscriptionWhereInput = {
    OR: [{ planType: "trial" }, { package: { isTrial: true } }],
  };
  const doctors = await prisma.user.findMany({
    where: { type: "doctor", subscriptions: { some: trialWhere } },
    select: {
      name: true,
      phoneNumber: true,
      activeSessionId: true,
      clinicAcquisition: { select: { accountMode: true, firstSigninAt: true } },
      subscriptions: {
        where: trialWhere,
        select: { startsAt: true, endsAt: true, status: true, updatedAt: true },
        orderBy: { startsAt: "asc" },
      },
    },
    orderBy: { id: "asc" },
  });
  const report = buildTrialSigninReport(doctors);

  if (new URL(request.url).searchParams.get("format") === "csv") {
    return new Response(trialSigninCsv(report.contacts), {
      headers: {
        ...headers,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="rx-trial-signins.csv"',
      },
    });
  }
  return Response.json(report, { headers });
}
