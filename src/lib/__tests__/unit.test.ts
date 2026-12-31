import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { migrateRecipeFontId, recipeFontFamilyName } from "../recipe-fonts";
import { normalizeQueueStatus } from "../visit-queue/constants";
import { normalizePatientFieldsArray } from "../patient-field-display";
import { sendOtp } from "../otp";
import { sendCflowWelcomeMessage } from "../cflow-messages";
import {
  createClinicTaskSchema,
  updateClinicTaskSchema,
} from "../validations/tasks";
import { doctorOnboardingSchema } from "../validations/settings";
import {
  DEV_TEST_DOCTOR_PHONE,
  isDevTestDoctorPhone,
} from "../dev-test-doctor";
import { defaultRecipeSettingsForDoctor } from "../recipe-settings";
import { ACADEMIC_RECIPE_TEMPLATE_DEFAULTS } from "../academic-recipe-template";
import {
  applyRecipeTemplate,
  templatePrintHeaderHtml,
  templatePrintStyles,
} from "../recipe-templates";
import {
  buildBlueSidebarQrValue,
  resolveBlueSidebarCorePositions,
} from "../blue-sidebar-recipe-template";
import { paperDimensions, paperPageSizeCss } from "../recipe-paper";
import {
  ACCOUNT_DELETE_PHRASES,
  isValidAccountDeletePhrase,
} from "../account-deletion";
import { optimizeUploadedImage } from "../upload";
import {
  prescriptionDraftHasContent,
  type PrescriptionComposerDraft,
} from "../prescription-draft";
import {
  CLINIC_FEATURE_KEYS,
  isClinicFeatureEffectivelyEnabled,
  resolveClinicFeatureForPath,
} from "../clinic-features-shared";
import {
  buildPrescriptionAdditionalInfo,
  readPrescriptionDocumentMeta,
} from "../prescription-document-kind";
import { prescriptionSchema } from "../validations/rx";
import { composeInternationalPhone } from "../phone-countries";
import {
  buildVisitStatsMap,
  getPhoneLookupVariants,
  normalizePhoneForAuth,
} from "../patient-utils";
import { buildDashboardVisitActivity } from "../dashboard-visit-activity";
import { seoPages } from "../seo-pages";
import { apiOk } from "../api/response";
import { serializeForJson } from "../bigint";
import { readApiResponse } from "../api/read-response";
import { manualVisitCreateSchema } from "../validations/visit";
import { readMedicinePage } from "../data/medicine-page";
import { buildPaginationMeta } from "../pagination";
import { sessionDateTimeInput, sessionVisitDate } from "../treatment/session-datetime";
import { treatmentSessionUpdateSchema } from "../validations/treatment";

describe("medicine library searches", () => {
  it("uses all server matches even when the offline cache already has a match", async () => {
    const remote = { medicines: ["match on page 1", "match from another page"], pagination: buildPaginationMeta(1, 20, 121) };
    const result = await readMedicinePage({
      online: true, page: 1, pageSize: 20,
      remote: async () => remote,
      local: async () => { throw new Error("Partial cache must not override the server"); },
    });
    assert.deepEqual(result, remote);
    assert.equal(result.pagination.total, 121);
  });

  it("keeps a successful empty search empty instead of returning stale cached matches", async () => {
    const result = await readMedicinePage({
      online: true, page: 1, pageSize: 20,
      remote: async () => ({ medicines: [], pagination: buildPaginationMeta(1, 20, 0) }),
      local: async () => ["deleted cached match"],
    });
    assert.deepEqual(result.medicines, []);
  });

  it("paginates the offline library when disconnected or the server is unreachable", async () => {
    const local = Array.from({ length: 41 }, (_, index) => `Medicine ${index}`);
    for (const online of [false, true]) {
      const result = await readMedicinePage({
        online, page: 2, pageSize: 20,
        remote: async () => { if (!online) assert.fail("Offline search called the server"); throw new Error("Network unavailable"); },
        local: async () => local,
      });
      assert.deepEqual(result.medicines, local.slice(20, 40));
      assert.equal(result.pagination.total, 41);
    }
  });
});

describe("treatment session date and time", () => {
  it("initializes datetime-local with the clinic Baghdad day and time", () => {
    assert.equal(sessionDateTimeInput(new Date("2026-10-07T21:30:00Z")), "2026-10-08T00:30");
  });

  it("keeps the clinic visit on the selected Baghdad day after midnight", () => {
    assert.equal(sessionVisitDate(new Date("2026-10-07T21:30:00Z")).toISOString(), "2026-10-08T00:00:00.000Z");
    assert.equal(sessionVisitDate(new Date("2026-10-07T20:30:00Z")).toISOString(), "2026-10-07T00:00:00.000Z");
  });

  it("accepts a chosen historical timestamp for online and offline completion", () => {
    const performedAt = "2026-09-30T08:45:00.000Z";
    assert.equal(treatmentSessionUpdateSchema.parse({ status: "completed", performedAt }).performedAt, performedAt);
    assert.equal(treatmentSessionUpdateSchema.safeParse({ performedAt: "invalid" }).success, false);
  });
});

describe("manual visit validation", () => {
  it("rejects an empty visit after the form has been cleared", () => {
    assert.equal(manualVisitCreateSchema.safeParse({
      visitDate: "2026-10-04", summary: "  ", notes: "\n",
    }).success, false);
  });

  it("accepts clinical notes without a summary and validates request IDs", () => {
    const body = { visitDate: "2026-10-04", notes: "فتح حجرة" };
    assert.equal(manualVisitCreateSchema.safeParse(body).success, true);
    assert.equal(manualVisitCreateSchema.safeParse({ ...body, clientRequestId: "invalid" }).success, false);
  });
});

const originalFetch = globalThis.fetch;
const originalCflowKey = process.env.CFLOW_OTP_KEY;
const originalCflowUrl = process.env.CFLOW_OTP_URL;
const originalCflowMessagesKey = process.env.CFLOW_MESSAGES_KEY;
const originalCflowMessagesUrl = process.env.CFLOW_MESSAGES_URL;

describe("clinic sync", () => {
  it("counts repeated explicit visits and only additional prescription days", () => {
    const first = new Date(2026, 5, 1);
    const second = new Date(2026, 5, 2);
    const result = buildVisitStatsMap([
      { patientId: 1n, prescriptionDate: second },
      { patientId: 1n, prescriptionDate: first },
      { patientId: 1n, prescriptionDate: second },
      { patientId: 2n, prescriptionDate: first },
      { patientId: 3n, prescriptionDate: null },
    ], [
      { patientId: 1n, visitDate: first },
      { patientId: 1n, visitDate: first },
      { patientId: 4n, visitDate: second },
    ]);
    assert.deepEqual(result.get("1"), { visitCount: 3, lastVisit: second.toISOString() });
    assert.equal(result.get("2")?.visitCount, 1);
    assert.equal(result.has("3"), false);
    assert.equal(result.get("4")?.visitCount, 1);
  });

  it("preserves API JSON and status without cloning the payload", async () => {
    const payload = { id: 21n, at: new Date(0), text: "اختبار", items: [null, undefined, 1.5],
      decimal: { toFixed: () => "1.25", toString: () => "1.25" } };
    const response = apiOk(payload, 201);
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(await response.text(), JSON.stringify(serializeForJson(payload)));
  });
});

describe("API response parsing", () => {
  it("returns JSON payloads", async () => {
    const response = Response.json({ success: true });

    assert.deepEqual(
      await readApiResponse(response, "service unavailable"),
      { success: true }
    );
  });

  it("replaces HTML parser errors with a safe message", async () => {
    const response = new Response("<!DOCTYPE html><title>Bad gateway</title>", {
      status: 502,
      headers: { "Content-Type": "text/html" },
    });

    await assert.rejects(
      readApiResponse(response, "service unavailable"),
      { message: "service unavailable" }
    );
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalCflowKey === undefined) delete process.env.CFLOW_OTP_KEY;
  else process.env.CFLOW_OTP_KEY = originalCflowKey;
  if (originalCflowUrl === undefined) delete process.env.CFLOW_OTP_URL;
  else process.env.CFLOW_OTP_URL = originalCflowUrl;
  if (originalCflowMessagesKey === undefined) delete process.env.CFLOW_MESSAGES_KEY;
  else process.env.CFLOW_MESSAGES_KEY = originalCflowMessagesKey;
  if (originalCflowMessagesUrl === undefined) delete process.env.CFLOW_MESSAGES_URL;
  else process.env.CFLOW_MESSAGES_URL = originalCflowMessagesUrl;
});

describe("SEO and AI discovery pages", () => {
  it("keeps canonical paths unique and all internal recommendations valid", () => {
    const paths = seoPages.map((page) => page.path);
    const knownPaths = new Set(paths);

    assert.equal(knownPaths.size, paths.length);
    for (const page of seoPages) {
      assert.match(page.path, /^\/[a-z0-9-/]+$/);
      assert.ok(page.metaTitle.length >= 20 && page.metaTitle.length <= 65);
      assert.ok(page.description.length >= 80 && page.description.length <= 180);
      for (const relatedPath of page.relatedPaths) {
        assert.ok(knownPaths.has(relatedPath), `${page.path} links to unknown SEO page ${relatedPath}`);
      }
    }
  });

  it("gives high-intent editorial pages quotable answers and trust signals", () => {
    const editorialPages = seoPages.filter(
      (page) => page.kind === "article" || page.kind === "comparison"
    );

    assert.ok(editorialPages.length >= 3);
    for (const page of editorialPages) {
      assert.ok(page.quickAnswer && page.quickAnswer.length >= 100);
      assert.ok(page.keyFacts && page.keyFacts.length >= 4);
      assert.ok(page.author);
      assert.ok(page.publishedAt);
      assert.ok(page.updatedAt);
    }
  });
});

describe("admin dashboard visit activity", () => {
  it("counts prescription and explicit visits once per patient and day", () => {
    const periodStart = new Date(2026, 7, 1);
    const previousStart = new Date(2026, 6, 18);
    const activity = buildDashboardVisitActivity(
      [
        { doctorId: 10n, patientId: 1n, date: new Date(2026, 7, 2, 9) },
        { doctorId: 10n, patientId: 1n, date: new Date(2026, 7, 2, 12) },
        { doctorId: 10n, patientId: 1n, date: new Date(2026, 7, 2, 15) },
        { doctorId: 10n, patientId: 2n, date: new Date(2026, 7, 2, 10) },
        { doctorId: 10n, patientId: 1n, date: new Date(2026, 7, 3, 10) },
        { doctorId: 10n, patientId: 3n, date: new Date(2026, 6, 25, 10) },
        { doctorId: 20n, patientId: 4n, date: new Date(2026, 7, 2, 10) },
        { doctorId: null, patientId: 5n, date: new Date(2026, 7, 2, 10) },
      ],
      periodStart,
      previousStart
    );

    assert.equal(activity.currentCounts.get("10"), 3);
    assert.equal(activity.previousCounts.get("10"), 1);
    assert.equal(activity.currentCounts.get("20"), 1);
    assert.equal(activity.currentTrend.get("2026-08-02"), 3);
    assert.equal(activity.currentTrend.get("2026-08-03"), 1);
  });
});

describe("recipe fonts", () => {
  it("migrates legacy font ids", () => {
    assert.equal(migrateRecipeFontId("Cairo"), "cairo");
    assert.equal(migrateRecipeFontId("FF_Shamel"), "amiri");
    assert.equal(migrateRecipeFontId("lateef"), "lateef");
  });

  it("builds css family names", () => {
    assert.equal(recipeFontFamilyName("aref_ruqaa_ink"), "RX aref ruqaa ink");
  });
});

describe("visit queue", () => {
  it("normalizes arrived into waiting", () => {
    assert.equal(normalizeQueueStatus("arrived"), "waiting");
    assert.equal(normalizeQueueStatus("scheduled"), "scheduled");
  });
});

describe("patient fields", () => {
  it("normalizes array and wrapped shapes", () => {
    const row = { id: 1, name: "x" } as never;
    assert.deepEqual(normalizePatientFieldsArray([row]), [row]);
    assert.deepEqual(normalizePatientFieldsArray({ fields: [row] }), [row]);
    assert.deepEqual(normalizePatientFieldsArray(undefined), []);
  });
});

describe("doctor onboarding", () => {
  it("trims profile data and normalizes optional values", () => {
    const data = doctorOnboardingSchema.parse({
      clinicName: "  عيادة الشفاء  ",
      doctorName: "  د. أحمد محمد  ",
      doctorSpecialty: "  طب الأسنان  ",
      professionalTitle: "",
      licenseNumber: "  01663/23  ",
      services: "زراعة الأسنان\nتبييض الأسنان",
      phoneNumber: " 07700000000 ",
      email: "",
      address: "  بغداد — الكرادة  ",
    });

    assert.equal(data.doctorName, "د. أحمد محمد");
    assert.equal(data.clinicName, "عيادة الشفاء");
    assert.equal(data.professionalTitle, null);
    assert.equal(data.licenseNumber, "01663/23");
    assert.equal(data.email, null);
  });

  it("rejects incomplete required prescription data", () => {
    assert.equal(
      doctorOnboardingSchema.safeParse({
        doctorName: "د",
        doctorSpecialty: "",
        phoneNumber: "123",
        address: "",
      }).success,
      false
    );
  });

  it("uses the readable academic A5 prescription as the new-doctor default", () => {
    const settings = defaultRecipeSettingsForDoctor(99, {
      name: "د. اختبار",
      phoneNumber: "07700000000",
    });

    assert.equal(settings.designTemplate, "academic");
    assert.equal(settings.paperSize, "A5");
    assert.equal(settings.fontSize, "17");
    assert.equal(
      settings.designItemsHeight,
      ACADEMIC_RECIPE_TEMPLATE_DEFAULTS.designItemsHeight
    );
    assert.equal(settings.designPatientX, 69.5);
    assert.equal(settings.designAgeX, 41);
    assert.equal(settings.designDateX, 17);
  });

  it("allows the academic doctor description to wrap without a line limit", () => {
    const styles = templatePrintStyles("academic", "#075985");

    assert.match(
      styles,
      /\.tpl-academic-title \{[^}]*white-space:pre-line;/
    );
    assert.doesNotMatch(
      styles,
      /\.tpl-academic-title \{[^}]*(?:max-height|white-space:nowrap|text-overflow:ellipsis);/
    );
  });

  it("applies the customizable blue sidebar design as landscape A5", () => {
    const current = defaultRecipeSettingsForDoctor(99);
    const settings = applyRecipeTemplate(current, "sidebar_blue");

    assert.equal(settings.designTemplate, "sidebar_blue");
    assert.equal(settings.paperSize, "A5_LANDSCAPE");
    assert.deepEqual(paperDimensions(settings.paperSize), {
      width: "210mm",
      height: "148mm",
    });
    assert.equal(paperPageSizeCss(settings.paperSize), "210mm 148mm");
    assert.equal(settings.designPatientX, 40);
    assert.equal(settings.designAgeX, 14);
    assert.equal(settings.designItemsWidth, 58);
  });

  it("upgrades the untouched legacy sidebar positions but preserves custom layouts", () => {
    assert.equal(
      resolveBlueSidebarCorePositions({
        designPatientX: 40,
        designPatientY: 13.3,
        designAgeX: 8.2,
        designAgeY: 13.3,
        designDateX: 8.3,
        designDateY: 22.6,
      }).designAgeX,
      14
    );
    assert.equal(
      resolveBlueSidebarCorePositions({
        designPatientX: 38,
        designPatientY: 13.3,
        designAgeX: 8.2,
        designAgeY: 13.3,
        designDateX: 8.3,
        designDateY: 22.6,
      }).designAgeX,
      8.2
    );
  });

  it("renders separate patient and demographics bands in print output", () => {
    const html = templatePrintHeaderHtml(
      "sidebar_blue",
      {
        clinicName: "Clinic",
        doctorName: "Doctor",
        doctorSpecialty: "Specialty",
        professionalTitle: null,
        licenseNumber: null,
        services: null,
        phoneNumber: null,
        email: null,
        address: null,
        additionalText1: null,
      },
      null,
      (value) => value
    );

    assert.match(html, /tpl-sidebar-demographics-band/);
    assert.doesNotMatch(html, /tpl-sidebar-age-label/);
  });

  it("encodes the sidebar QR as a contact card", () => {
    const value = buildBlueSidebarQrValue({
      clinicName: "RX Clinic",
      doctorName: "Doctor",
      phoneNumber: "+9647700000000",
      email: "doctor@example.com",
      address: "Baghdad",
    });

    assert.match(value, /^BEGIN:VCARD/m);
    assert.match(value, /TEL:\+9647700000000/);
    assert.match(value, /EMAIL:doctor@example\.com/);
    assert.match(value, /END:VCARD$/m);
  });

  it("uses a saved QR link instead of the generated contact card", () => {
    const instagramUrl = "https://www.instagram.com/mohammedalsharaa.clinic";
    const value = buildBlueSidebarQrValue({
      doctorName: "Doctor",
      qrValue: instagramUrl,
      phoneNumber: "+9647700000000",
    });

    assert.equal(value, instagramUrl);
  });
});

describe("repeatable test doctor", () => {
  it("recognizes Iraqi local and international formats in production", () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";

    try {
      assert.equal(isDevTestDoctorPhone(DEV_TEST_DOCTOR_PHONE), true);
      assert.equal(isDevTestDoctorPhone("+964 770 000 0000"), true);
      assert.equal(isDevTestDoctorPhone("07711111111"), false);
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });
});

describe("Iraqi auth phone numbers", () => {
  it("accepts Zain 078 numbers in local and international forms", () => {
    assert.equal(
      composeInternationalPhone("+964", "0780 123 4567"),
      "+9647801234567"
    );
    assert.equal(normalizePhoneForAuth("07801234567"), "+9647801234567");
    assert.equal(
      normalizePhoneForAuth("+964 780 123 4567"),
      "+9647801234567"
    );
    assert.ok(
      getPhoneLookupVariants("07801234567").includes("+9647801234567")
    );
  });

  it("normalizes pasted full and Arabic-digit phone numbers", () => {
    assert.equal(
      composeInternationalPhone("+964", "+964 780 123 4567"),
      "+9647801234567"
    );
    assert.equal(
      composeInternationalPhone("+964", "٠٧٨٠١٢٣٤٥٦٧"),
      "+9647801234567"
    );
  });
});

describe("account deletion confirmations", () => {
  it("accepts only the exact Arabic or English destructive-action phrase", () => {
    assert.equal(isValidAccountDeletePhrase(ACCOUNT_DELETE_PHRASES.ar), true);
    assert.equal(isValidAccountDeletePhrase(ACCOUNT_DELETE_PHRASES.en), true);
    assert.equal(isValidAccountDeletePhrase("حذف حسابي"), false);
    assert.equal(isValidAccountDeletePhrase("delete my account"), false);
  });
});

describe("uploaded images", () => {
  it("keeps transparent PNG pixels transparent after optimization", async () => {
    const transparentPng = await sharp({
      create: {
        width: 4,
        height: 4,
        channels: 4,
        background: { r: 15, g: 90, b: 130, alpha: 0 },
      },
    })
      .png()
      .toBuffer();

    const optimized = await optimizeUploadedImage(transparentPng, 4);
    const metadata = await sharp(optimized).metadata();
    const pixel = await sharp(optimized).ensureAlpha().raw().toBuffer();

    assert.equal(metadata.format, "webp");
    assert.equal(metadata.hasAlpha, true);
    assert.equal(pixel[3], 0);
  });
});

describe("prescription drafts", () => {
  const emptyDraft: PrescriptionComposerDraft = {
    version: 1,
    doctorId: 7,
    savedAt: "2026-08-03T10:00:00.000Z",
    currentPrescriptionId: null,
    prescriptionNumber: 12,
    prescriptionDate: "2026-08-03",
    patientSearch: "",
    selectedPatient: null,
    showNewPatient: false,
    newPatientInitialName: "",
    newPatientDraft: null,
    diagnosis: "",
    consultationFee: 0,
    consultationFeeWaived: false,
    items: [
      {
        key: "medicine-row-0",
        name: "",
        type: "",
        dosage: "",
        quantity: "",
        period: "",
        timeOfUse: "",
      },
    ],
    fieldValues: {},
    xrayImage: null,
    analysisImage: null,
  };

  it("ignores an untouched composer and keeps meaningful medicine input", () => {
    assert.equal(prescriptionDraftHasContent(emptyDraft), false);
    assert.equal(
      prescriptionDraftHasContent({
        ...emptyDraft,
        items: [{ ...emptyDraft.items[0]!, dosage: "500 mg" }],
      }),
      true
    );
  });
});

describe("prescription and message documents", () => {
  it("allows a selected patient to be saved without medicines", () => {
    const result = prescriptionSchema.safeParse({
      patientId: 7,
      prescriptionDate: new Date().toISOString(),
      items: [],
    });
    assert.equal(result.success, true);
  });

  it("stores message mode and keeps unrelated additional information", () => {
    const info = buildPrescriptionAdditionalInfo(
      { source: "composer" },
      "message",
      "راجع العيادة بعد أسبوع"
    );
    assert.deepEqual(readPrescriptionDocumentMeta(info), {
      documentKind: "message",
      messageText: "راجع العيادة بعد أسبوع",
    });
    assert.equal(info.source, "composer");
  });
});

describe("clinic feature dependencies", () => {
  it("hides treatment everywhere when dental is disabled", () => {
    const enabledMap = Object.fromEntries(
      CLINIC_FEATURE_KEYS.map((key) => [key, true])
    ) as Record<(typeof CLINIC_FEATURE_KEYS)[number], boolean>;

    enabledMap.dental = false;
    assert.equal(
      isClinicFeatureEffectivelyEnabled(enabledMap, "treatment"),
      false
    );
    assert.equal(isClinicFeatureEffectivelyEnabled(enabledMap, "patients"), true);

    enabledMap.dental = true;
    enabledMap.treatment = false;
    assert.equal(
      isClinicFeatureEffectivelyEnabled(enabledMap, "treatment"),
      false
    );
    assert.equal(resolveClinicFeatureForPath("/patients/9/dental"), "dental");
  });
});

describe("clinic tasks", () => {
  it("normalizes optional links and applies a normal priority", () => {
    const task = createClinicTaskSchema.parse({
      title: "  Call the patient  ",
      assignedToId: null,
      patientId: null,
      dueAt: "2026-07-27T09:30:00.000Z",
    });

    assert.equal(task.title, "Call the patient");
    assert.equal(task.priority, "normal");
    assert.equal(task.assignedToId, null);
  });

  it("rejects unsafe task states and empty updates", () => {
    assert.equal(
      createClinicTaskSchema.safeParse({
        title: "x",
        priority: "critical",
      }).success,
      false
    );
    assert.equal(updateClinicTaskSchema.safeParse({}).success, false);
    assert.equal(
      updateClinicTaskSchema.safeParse({ status: "in_progress" }).success,
      true
    );
  });
});

describe("CFlow OTP client", () => {
  it("uses the configured base URL without a duplicate slash", async () => {
    process.env.CFLOW_OTP_KEY = "test-key";
    process.env.CFLOW_OTP_URL = "https://otp.example.test/api/otp/";
    let requestedUrl = "";
    globalThis.fetch = async (input) => {
      requestedUrl = String(input);
      return Response.json(
        {
          success: false,
          error: { code: "invalid_phone" },
          request_trace_id: "trace-test",
        },
        { status: 422 }
      );
    };

    const result = await sendOtp("invalid-phone");

    assert.equal(requestedUrl, "https://otp.example.test/api/otp/send");
    assert.equal(result.ok, false);
    assert.equal(result.status, 422);
    assert.equal(result.upstreamCode, "invalid_phone");
    assert.equal(result.requestTraceId, "trace-test");
  });

  it("identifies an upstream API-key rejection as configuration failure", async () => {
    process.env.CFLOW_OTP_KEY = "rejected-key";
    globalThis.fetch = async () =>
      Response.json(
        { success: false, error: { code: "unauthorized" } },
        { status: 401 }
      );

    const result = await sendOtp("+9647000000000");

    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.match(result.error ?? "", /غير مهيأة/);
  });
});

describe("CFlow welcome messages", () => {
  it("sends the welcome template once with a stable idempotency key", async () => {
    process.env.CFLOW_MESSAGES_KEY = "test-message-key";
    process.env.CFLOW_MESSAGES_URL = "https://messages.example.test/api/send/";
    let requestedUrl = "";
    let requestInit: RequestInit | undefined;
    globalThis.fetch = async (input, init) => {
      requestedUrl = String(input);
      requestInit = init;
      return Response.json({ success: true }, { status: 201 });
    };

    const result = await sendCflowWelcomeMessage({
      doctorId: "42",
      name: "أحمد علي",
      phone: "07847076026",
    });

    assert.equal(result.ok, true);
    assert.equal(requestedUrl, "https://messages.example.test/api/send");
    assert.equal(
      new Headers(requestInit?.headers).get("Idempotency-Key"),
      "rx-doctor-42-welcome-v1"
    );
    assert.deepEqual(JSON.parse(String(requestInit?.body)), {
      phone: "+9647847076026",
      name: "أحمد علي",
      variables: ["أحمد علي"],
    });
  });
});

// Clinical identifiers are verified against ADA's published ISO 3950 mapping.
import { FDI_ALL } from "../dental/constants";
import { getToothKind, TOOTH_TRANSFORMS } from "../dental/tooth-layout";
import { toggleToothStatus } from "../dental/findings";
import { dentalChartUpdateSchema } from "../validations/dental";
import { mergeDentalTissueFindings } from "../dental/tissue-regions";
import { periodontalMeshToFdi } from "../dental/periodontal-mapping";
import { currencyTotals } from "../finance/currency-totals";
import { formatMoney } from "../finance/constants";
import { financeTransactionSchema } from "../validations/finance";

describe("permanent FDI chart and multiple findings", () => {
  it("contains all 32 unique ISO identifiers including the four wisdom teeth", () => {
    const expected = [1, 2, 3, 4].flatMap((quadrant) => Array.from({ length: 8 }, (_, i) => quadrant * 10 + i + 1));
    assert.deepEqual([...FDI_ALL].sort((a, b) => a - b), expected);
    assert.equal(Object.keys(TOOTH_TRANSFORMS).length, 32);
    for (const quadrant of [1, 2, 3, 4]) {
      assert.deepEqual(Array.from({ length: 8 }, (_, i) => getToothKind(quadrant * 10 + i + 1)), ["incisor", "incisor", "canine", "premolar", "premolar", "molar", "molar", "molar"]);
    }
    for (const invalid of [0, 19, 20, 29, 39, 49, 51]) assert.throws(() => getToothKind(invalid));
  });
  it("places patient right on screen left and aligns opposing incisors", () => {
    assert.ok(TOOTH_TRANSFORMS[11].position[0] < 0);
    assert.ok(TOOTH_TRANSFORMS[41].position[0] < 0);
    assert.ok(TOOTH_TRANSFORMS[21].position[0] > 0);
    assert.ok(TOOTH_TRANSFORMS[31].position[0] > 0);
    for (let unit = 1; unit <= 8; unit++) {
      const right = TOOTH_TRANSFORMS[(10 + unit) as keyof typeof TOOTH_TRANSFORMS];
      const left = TOOTH_TRANSFORMS[(20 + unit) as keyof typeof TOOTH_TRANSFORMS];
      assert.equal(right.position[0], -left.position[0]);
      assert.equal(right.position[2], left.position[2]);
      const lower = TOOTH_TRANSFORMS[(40 + unit) as keyof typeof TOOTH_TRANSFORMS];
      assert.equal(lower.position[0], right.position[0]);
      assert.ok(right.position[1] > lower.position[1]);
    }
  });
  it("keeps root canal and crown together, removes each independently, and clears to healthy", () => {
    const root = toggleToothStatus(["healthy"], "root_canal");
    const combined = toggleToothStatus(root.statuses, "crown");
    assert.deepEqual(combined.statuses, ["root_canal", "crown"]);
    const saved = dentalChartUpdateSchema.parse({ teeth: [{ toothFdi: 16, ...combined }] });
    assert.deepEqual(saved.teeth[0].statuses, ["root_canal", "crown"]);
    assert.deepEqual(toggleToothStatus(combined.statuses, "crown").statuses, ["root_canal"]);
    assert.deepEqual(toggleToothStatus(combined.statuses, "healthy"), { status: "healthy", statuses: ["healthy"] });
    assert.equal(dentalChartUpdateSchema.parse({ teeth: [{ toothFdi: 16, status: "root_canal" }] }).teeth[0].statuses[0], "root_canal");
    assert.equal(dentalChartUpdateSchema.safeParse({ teeth: [{ toothFdi: 19, status: "healthy" }] }).success, false);
  });
});

describe("findings on the unified dental model", () => {
  it("matches anatomical mesh names to the patient's FDI quadrants", () => {
    assert.equal(periodontalMeshToFdi("upper-right-central-incisor"), 11);
    assert.equal(periodontalMeshToFdi("upper-left-second-molar"), 27);
    assert.equal(periodontalMeshToFdi("lower-left-lateral-incisor"), 32);
    assert.equal(periodontalMeshToFdi("lower-right-first-molar"), 46);
    assert.equal(periodontalMeshToFdi("lower-gum"), undefined);
    assert.equal(periodontalMeshToFdi("upper-right-third-molar"), undefined);
  });

  it("patches findings by region and preserves the other regions", () => {
    const initial = dentalChartUpdateSchema.parse({
      tissueFindings: [
        { region: "upper-gum", diagnoses: ["gingivitis", "gingivitis"], notes: " Site A " },
        { region: "mandible", diagnoses: ["jawCyst"], notes: null },
      ],
    }).tissueFindings;
    assert.deepEqual(initial[0], { region: "upper-gum", diagnoses: ["gingivitis"], notes: "Site A" });

    const changes = dentalChartUpdateSchema.parse({
      tissueFindings: [{ region: "upper-gum", diagnoses: [], notes: " " }],
    }).tissueFindings;
    assert.deepEqual(mergeDentalTissueFindings(initial, changes), [initial[1]]);
    assert.equal(dentalChartUpdateSchema.safeParse({ tissueFindings: [...changes, ...changes] }).success, false);
    assert.equal(dentalChartUpdateSchema.safeParse({
      tissueFindings: [{ region: "unknown", diagnoses: [], notes: null }],
    }).success, false);
  });
});

describe("currency amounts", () => {
  it("keeps USD and IQD balances separate", () => {
    assert.deepEqual(currencyTotals([
      { type: "income", currency: "IQD", amount: 25000 },
      { type: "income", currency: "USD", amount: 20.5 },
      { type: "expense", currency: "USD", amount: 0.5 },
    ]), [
      { currency: "IQD", income: 25000, expense: 0, balance: 25000 },
      { currency: "USD", income: 20.5, expense: 0.5, balance: 20 },
    ]);
    assert.equal(formatMoney(20.5, "USD", "en"), "20.5 USD");
  });
  it("validates currency and preserves dollar cents", () => {
    const transaction = { type: "income", category: "consultation", amount: 12.75, currency: "USD", transactionDate: "2026-10-03" };
    assert.equal(financeTransactionSchema.parse(transaction).amount, 12.75);
    assert.equal(financeTransactionSchema.safeParse({ ...transaction, currency: "EUR" }).success, false);
  });
});

import { buildTreatmentPlanMarkers } from "../dental/treatment-plan-markers";
import type { TreatmentPlanDto } from "../api/rx-client";
it("counts sessions from both procedures on the same tooth", () => {
  const plans = [
    { toothFdi: 16, treatmentType: "root_canal", status: "active", totalSessions: 3, sessions: [{ status: "completed" }] },
    { toothFdi: 16, treatmentType: "crown", status: "active", totalSessions: 2, sessions: [] },
    { toothFdi: 16, treatmentType: "implant", status: "cancelled", totalSessions: 4, sessions: [] },
  ] as unknown as TreatmentPlanDto[];
  const markers = buildTreatmentPlanMarkers(plans);
  assert.equal(markers.length, 1);
  assert.equal(markers[0].totalSessions, 5);
  assert.equal(markers[0].completedSessions, 1);
});

import { buildTrialSigninReport, trialSigninCsv, type TrialSigninDoctor } from "../trial-signin-report";

describe("trial sign-in report", () => {
  it("includes a verified first sign-in during a trial, not mere registration", () => {
    const date = (day: number) => new Date(Date.UTC(2026, 11, day));
    const doctor = (phoneNumber: string, firstSigninAt: Date | null, overrides: Partial<TrialSigninDoctor> = {}): TrialSigninDoctor => ({
      name: "Doctor", phoneNumber, activeSessionId: null,
      clinicAcquisition: { accountMode: "real", firstSigninAt },
      subscriptions: [{ startsAt: date(1), endsAt: date(15), status: "active", updatedAt: date(1) }],
      ...overrides,
    });
    const report = buildTrialSigninReport([
      doctor("07711111111", date(2)),
      doctor("+9647711111111", date(3)), // same canonical number
      doctor("07722222222", null),
      doctor("07733333333", date(15)), // end is exclusive
      doctor("07744444444", date(0)),
      doctor("07755555555", date(2), { subscriptions: [{ startsAt: date(1), endsAt: date(15), status: "superseded", updatedAt: date(5) }] }),
      doctor("07766666666", date(7), { subscriptions: [{ startsAt: date(1), endsAt: date(15), status: "cancelled", updatedAt: date(5) }] }),
      doctor("07700000000", date(2)),
      doctor("+9647000000000", date(2)),
      doctor("07788888888", date(2), { clinicAcquisition: { accountMode: "test", firstSigninAt: date(2) } }),
      doctor("07799999999", null, { clinicAcquisition: null }),
      doctor("invalid", date(2)),
    ], date(30));
    assert.deepEqual(report.contacts.map(c => c.phone), ["+9647711111111", "+9647755555555"]);
    assert.deepEqual(report.summary, { trialDoctors: 12, confirmed: 2, unrecorded: 2, outsideTrial: 3, excludedTest: 3, invalidPhone: 1, duplicatePhone: 1 });
    assert.equal(report.contacts[1].trialEndsAt, date(5).toISOString());
  });
  it("exports only name and phone and neutralizes spreadsheet formulas", () => {
    const csv = trialSigninCsv([{ name: '=HYPERLINK("x")', phone: "+9647711111111", firstSigninAt: "private", trialStartsAt: "private", trialEndsAt: "private" }]);
    assert.ok(csv.includes('"\'=HYPERLINK(""x"")","9647711111111"'));
    assert.ok(!csv.includes("private"));
  });
});
