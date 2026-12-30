import { isDevTestDoctorPhone } from "./dev-test-doctor";
import { PUBLIC_DEMO_SESSION_ID } from "./demo/constants";
import { normalizePhoneForAuth } from "./patient-utils";

type TrialPeriod = {
  startsAt: Date;
  endsAt: Date;
  status: string;
  updatedAt: Date | null;
};

export type TrialSigninDoctor = {
  name: string;
  phoneNumber: string;
  activeSessionId: string | null;
  clinicAcquisition: { accountMode: string; firstSigninAt: Date | null } | null;
  subscriptions: TrialPeriod[];
};

export function buildTrialSigninReport(doctors: TrialSigninDoctor[], now = new Date()) {
  const contacts: { name: string; phone: string; firstSigninAt: string; trialStartsAt: string; trialEndsAt: string }[] = [];
  let unrecorded = 0;
  let outsideTrial = 0;
  let excludedTest = 0;
  let invalidPhone = 0;
  let duplicatePhone = 0;
  const phones = new Set<string>();
  for (const doctor of doctors) {
    const acquisition = doctor.clinicAcquisition;
    if (doctor.activeSessionId === PUBLIC_DEMO_SESSION_ID ||
        doctor.phoneNumber.replace(/\D/g, "") === "9647000000000" ||
        isDevTestDoctorPhone(doctor.phoneNumber) ||
        (acquisition && acquisition.accountMode !== "real")) {
      excludedTest++;
      continue;
    }
    const signin = acquisition?.firstSigninAt;
    if (!signin) {
      unrecorded++;
      continue;
    }
    const matched = doctor.subscriptions.map(period => {
      const interrupted = period.status === "cancelled" || period.status === "superseded";
      const end = interrupted && period.updatedAt && period.updatedAt < period.endsAt
        ? period.updatedAt : period.endsAt;
      return { start: period.startsAt, end, uncertain: interrupted && !period.updatedAt };
    }).find(period => !period.uncertain && signin >= period.start && signin < period.end && signin <= now);
    if (!matched) {
      outsideTrial++;
      continue;
    }
    let phone: string;
    try {
      phone = normalizePhoneForAuth(doctor.phoneNumber);
    } catch {
      invalidPhone++;
      continue;
    }
    if (phones.has(phone)) {
      duplicatePhone++;
      continue;
    }
    phones.add(phone);
    contacts.push({
      name: doctor.name,
      phone,
      firstSigninAt: signin.toISOString(),
      trialStartsAt: matched.start.toISOString(),
      trialEndsAt: matched.end.toISOString(),
    });
  }
  return {
    summary: { trialDoctors: doctors.length, confirmed: contacts.length, unrecorded, outsideTrial, excludedTest, invalidPhone, duplicatePhone },
    contacts,
  };
}

/** Export just the contact fields, with spreadsheet formula injection protection. */
export function trialSigninCsv(contacts: ReturnType<typeof buildTrialSigninReport>["contacts"]) {
  const quote = (value: string) => {
    const safe = /^[\s\uFEFF]*[=+\-@\t\r\n]/u.test(value) ? "'" + value : value;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  return "\uFEFFname,phone\r\n" + contacts.map(contact =>
    [quote(contact.name), quote(contact.phone.replace(/^\+/, ""))].join(",")
  ).join("\r\n");
}
