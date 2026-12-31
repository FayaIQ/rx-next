import { NextResponse } from "next/server";
import { jsonReplacer } from "@/lib/bigint";

export function apiOk<T>(data: T, status = 200) {
  // Avoid cloning the entire graph via JSON.parse before encoding it again.
  const body = JSON.stringify(data, jsonReplacer);
  if (body === undefined) throw new TypeError("Response is not JSON serializable");
  return new NextResponse<T>(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function apiError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export function apiUnauthorized() {
  return apiError("غير مصرح", 401);
}

export function apiForbidden() {
  return apiError("غير مسموح", 403);
}

export function apiSubscriptionExpired() {
  return apiError("انتهى الاشتراك", 402);
}

export function apiNotFound(message = "غير موجود") {
  return apiError(message, 404);
}

export function apiServerError(message = "خطأ في الخادم", error?: unknown) {
  if (error !== undefined) {
    console.error("[api] server error:", error);
  }
  return apiError(message, 500);
}
