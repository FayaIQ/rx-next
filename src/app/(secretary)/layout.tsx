import { requireSecretaryArea } from "@/lib/auth-server";
import { listClinicFeatures } from "@/lib/clinic-features";
import { toUserId } from "@/lib/user-id";
import { resolveSecretaryDoctorId } from "@/lib/api/api-guard";
import { redirect } from "next/navigation";
import { ClinicFeaturesProvider } from "@/components/clinic/clinic-features-provider";
import SecretaryLayoutClient from "./secretary-layout-client";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function SecretaryLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await requireSecretaryArea();
  const clinic = await resolveSecretaryDoctorId(toUserId(session.user.id));
  if (clinic instanceof Response) redirect("/secretary");
  const features = await listClinicFeatures(clinic.doctorId);
  return (
    <ClinicFeaturesProvider features={features}>
      <SecretaryLayoutClient>{children}</SecretaryLayoutClient>
    </ClinicFeaturesProvider>
  );
}
