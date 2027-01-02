import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "./sdk-client";
import { PdfViewer } from "./pdf-viewer";
import { api, DEMO_TOKEN, DEMO_FEES_PIN, DEMO_PORTAL_PHONE, DEMO_PORTAL_PASSWORD, demoActive, enterDemo, exitDemo, resetDemo, demoPublicCase, type ApiResponse, type FeeEntry, type Deadline, type Procedure, type Original, type FeesData, type PortalOffice, type PortalRequest } from "./api";
import {
  TEMPLATES,
  TEMPLATE_CATEGORIES,
  categoryLabel,
  templateByKey,
  sheetToPrintHtml,
  sheetToText,
  imagesToPrintHtml,
  PRINT_FOOTER,
  type DocTemplate,
  type SheetData,
  type TemplateCategory,
} from "./templates";
import { COURT_GROUPS, courtKind, courtMatches, type CourtKind } from "./courts";
import { parseMahakimText } from "./mahakim-parse";
import { DemoAiAssistant } from "./ai-demo";

/* كان actionFields macro ديال الـSpace كيعطي attributes للحقول؛ في السيت
   الحي proxy كيرجع {} لأي حقل (spread خاوي، بلا أي أثر على الواجهة). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const FIELDS: any = new Proxy(
  {},
  { get: () => new Proxy({}, { get: () => ({}) }) },
);

type Data = ApiResponse<typeof api, "getAll">;
type Client = Data["clients"][number];
type CaseRow = Data["cases"][number];
type Session = Data["sessions"][number];
type Doc = Data["documents"][number];
type Task = Data["tasks"][number];
type ClientFile = Data["files"][number];
type SavedDoc = Data["savedDocuments"][number];
type Mode = "simple" | "arrange";
type Account = Data["accounts"][number];
type TeamMember = NonNullable<Data["office"]>["members"][number];
type TeamRole = TeamMember["teamRole"];
const TEAM_ROLE_LABEL: Record<TeamRole, string> = {
  owner: "المحامي (مول المكتب)",
  clerk: "الكاتبة/الكاتب",
  assistant: "مساعد",
  trainee: "المتمرن",
};
function memberName(data: Data, id: number | null | undefined): string {
  if (!id) return "";
  return data.office?.members.find((m) => m.id === id)?.name ?? "";
}
/** مهام اللي كيشوفها الداخل في «مهام اليوم»: مول المكتب كيشوف الكل،
    والعضو كيشوف مهامو والمهام المسندة للكل. */
function visibleTasks(data: Data): Task[] {
  const office = data.office;
  if (!office || office.isOwner || !data.account) return data.tasks;
  return data.tasks.filter((t) => !t.assigneeId || t.assigneeId === data.account!.id);
}
/* ---------- «انتهاء الملف»: أرشفة الملف ----------
   الملف المنتهي المؤرشف ما يبانش في الملفات النشيطة ولا
   جلسات اليوم/التخطيط ولا التنبيهات ولا جلسات الشهر PDF/واتساب،
   وبلا حذف أي بيانات/وثائق/أتعاب. الموكّل يبقى ظاهر بملفاتو
   النشيطة الأخرى؛ إلا سالينا مع ملفاتو كاملين كيمشي لقسم
   «موكّلين ملفاتهم منتهية». هادا ماشي «أرشيف الموكّلين» (الوثائق
   المصورة) — داك بوحدو. */
const activeCases = (data: Data): CaseRow[] => data.cases.filter((c) => !c.archived);
const archivedCases = (data: Data): CaseRow[] => data.cases.filter((c) => c.archived);
function archivedCaseIds(data: Data): Set<number> {
  return new Set(data.cases.filter((c) => c.archived).map((c) => c.id));
}
/** جلسات الملفات النشيطة فقط (بلا جلسات الملفات المنتهية). */
function activeSessions(data: Data): Session[] {
  const ids = archivedCaseIds(data);
  return data.sessions.filter((x) => !ids.has(x.caseId));
}
/** موكّل ملفاتو منتهية: عندو ملفات وكلهم مؤرشفين. اللي ما عندو حتى
    ملف باقي نشيط (يالاه تزاد). */
function clientFinished(data: Data, clientId: number): boolean {
  const mine = data.cases.filter((c) => c.clientId === clientId);
  return mine.length > 0 && mine.every((c) => c.archived);
}

type Tab = "today" | "planning" | "deadlines" | "cases" | "clients" | "archive" | "docs" | "tasks";

type Sheet =
  | { kind: "client"; client?: Client }
  | { kind: "case"; caseRow?: CaseRow; clientId?: number }
  | { kind: "session"; caseId: number; session?: Session }
  | { kind: "task"; task?: Task; date?: string; caseId?: number }
  | { kind: "document"; caseId: number; doc?: Doc }
  | { kind: "upload"; clientId?: number; caseId?: number }
  | { kind: "templatePicker"; clientId?: number; caseId?: number }
  | { kind: "template"; templateKey: string; clientId?: number; caseId?: number; savedId?: number }
  | { kind: "fileEdit"; file: ClientFile }
  | { kind: "completeTask"; task: Task }
  | { kind: "addMenu" }
  | null;

/* ---------- dates ---------- */
const pad = (n: number) => String(n).padStart(2, "0");
function toKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function parseKey(key: string): Date {
  const [y = 1970, m = 1, d = 1] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function addDaysKey(key: string, n: number): string {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return toKey(d);
}
const fmtDay = new Intl.DateTimeFormat("ar-MA-u-nu-latn", {
  weekday: "long",
  day: "numeric",
  month: "long",
});
const fmtDayShort = new Intl.DateTimeFormat("ar-MA-u-nu-latn", {
  weekday: "long",
  day: "numeric",
  month: "numeric",
});
const fmtMonth = new Intl.DateTimeFormat("ar-MA-u-nu-latn", {
  month: "long",
  year: "numeric",
});
function dayLabel(key: string, today: string): string {
  if (key === today) return "اليوم";
  if (key === addDaysKey(today, 1)) return "غدا";
  if (key === addDaysKey(today, 2)) return "بعد غدا";
  if (key === addDaysKey(today, -1)) return "البارح";
  return fmtDayShort.format(parseKey(key));
}
const WEEKDAYS = ["اثنين", "ثلاثاء", "أربعاء", "خميس", "جمعة", "سبت", "أحد"];
const CASE_TYPES = ["مدني", "جنائي", "أسرة", "تجاري", "إداري", "شغل", "جنحي", "عقاري", "أخرى"];
/* All courts live in courts.ts — picked from the list, never typed. */
const DOC_SUGGESTIONS = [
  "بطاقة التعريف الوطنية",
  "توكيل",
  "عقد",
  "شهادة السكنى",
  "محضر",
  "حكم",
  "رسم الولادة",
  "عقد الزواج",
  "شهادة طبية",
  "وصل الأداء",
];
const STATUS_LABEL: Record<CaseRow["status"], string> = {
  open: "جاري",
  judged: "محفوظ/محكوم",
  closed: "سالا",
};
/* ---------- mahakim.ma + رابط الموكّل ---------- */
const MAHAKIM_URL = "https://www.mahakim.ma/suivi/dossier-suivi";
function fullCaseNumber(c: CaseRow): string {
  return c.caseSeq && c.caseCode && c.caseYear
    ? `${c.caseSeq}/${c.caseCode}/${c.caseYear}`
    : c.caseNumber;
}
function latestUpdate(c: CaseRow) {
  return [...(c.updates ?? [])].sort((a, b) => b.createdAt - a.createdAt)[0];
}
/* فتح mahakim بلا bridge: window.open كيتسد بصمت داخل WebView
   ديال النسخ القديمة (ما فيهاش نوافذ متعددة)، فإلا رجع خاوي
   كنمشيو بالرابط نيشان والابليكاسيو كتحولو للمتصفح. */
function openMahakimFallback() {
  /* داخل الابليكاسيو: التنقل المباشر كيمر من shouldOverrideUrlLoading
     وكيفتح متصفح الهاتف، بينما window.open يقدر يتسد بصمت في
     WebView القديم. في المتصفح العادي كنفتحو تبويب جديد. */
  const inApp = Boolean((window as unknown as { DalilApp?: unknown }).DalilApp);
  if (inApp) { window.location.href = MAHAKIM_URL; return; }
  const w = window.open(MAHAKIM_URL, "_blank", "noopener,noreferrer");
  if (!w) window.location.href = MAHAKIM_URL;
}
async function copyMahakimNumber(num: string) {
  if (!num) return;
  try {
    await Promise.race([
      navigator.clipboard.writeText(num),
      new Promise((resolve) => window.setTimeout(resolve, 700)),
    ]);
    return;
  } catch { /* نجربو الطريقة القديمة لتحت */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = num;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  } catch { /* الرقم باين في الملف إلا ترفضات الحافظة */ }
}
async function openMahakim(c: CaseRow) {
  await copyMahakimNumber(fullCaseNumber(c));
  openMahakimFallback();
}
/* داخل ابليكاسيو الهاتف كاين bridge: الابليكاسيو كتحل mahakim
   في شاشة داخلية وكترجع بنص النتيجة عبر __dalilMahakimResult.
   النسخ القديمة (قبل 9) كانت تقدر تبقى بيضاء داخل WebView، لذلك
   السيت ما كيستعملش الشاشة الداخلية معها: كينسخ رقم الملف وكيفتح
   الاستمارة الرسمية في متصفح الهاتف. هكا التصليح كيوصل من السيت
   بلا ما نعتمدوا على تحديث يدوي. في المتصفح العادي نفس البديل. */
const MAHAKIM_INTERNAL_MIN_VERSION = 9;
interface DalilBridge {
  fetchMahakim: (caseId: number, seq: string, code: string, year: string, full: string) => void;
  appVersionCode?: () => number;
  checkUpdate?: () => void;
  scheduleReminders?: (json: string) => void;
  notificationStatus?: () => string;
  requestNotificationPermission?: () => void;
}
function rawDalilBridge(): DalilBridge | null {
  const b = (window as unknown as { DalilApp?: DalilBridge }).DalilApp;
  return b && typeof b.fetchMahakim === "function" ? b : null;
}
function dalilBridge(): DalilBridge | null {
  const b = rawDalilBridge();
  if (!b) return null;
  let version = 0;
  try { version = typeof b.appVersionCode === "function" ? b.appVersionCode() : 0; } catch { version = 0; }
  return version >= MAHAKIM_INTERNAL_MIN_VERSION ? b : null;
}
function requestAppUpdateIfOld() {
  const b = rawDalilBridge();
  if (!b || dalilBridge()) return;
  try { b.checkUpdate?.(); } catch { /* التحديث ماشي شرط باش تخدم الاستمارة */ }
}
/* زر «تتبع ملفات القضايا» في الصفحة الرئيسية: بلا رقم ملف، غير دخول نيشان
   للسيت الرسمي. داخل الابليكاسيو كيتحل في الشاشة الداخلية (caseId 0
   يعني تصفح فقط، ما كترجع حتى نتيجة لشي ملف)، وفي المتصفح تبويب جديد. */
function openMahakimHome() {
  requestAppUpdateIfOld();
  const bridge = dalilBridge();
  try {
    if (bridge) { bridge.fetchMahakim(0, "", "", "", ""); return; }
  } catch { /* bridge فشل: نكملو بالبديل */ }
  openMahakimFallback();
}
function clientShareUrl(c: CaseRow): string {
  return `${window.location.origin}/c/${c.shareToken}`;
}
/* ---------- تنبيهات الجلسات + جلسات الشهر ---------- */
interface ReminderSettings {
  enabled: boolean;
  dayBefore: boolean;
  dayBeforeHour: number;
  morning: boolean;
  morningHour: number;
}
const REMINDER_DEFAULTS: ReminderSettings = {
  enabled: true, dayBefore: true, dayBeforeHour: 18, morning: true, morningHour: 7,
};
function loadReminderSettings(): ReminderSettings {
  try {
    const raw = localStorage.getItem("dalil-reminders");
    if (raw) return { ...REMINDER_DEFAULTS, ...JSON.parse(raw) };
  } catch { /* الإعدادات الافتراضية */ }
  return { ...REMINDER_DEFAULTS };
}
function saveReminderSettings(st: ReminderSettings) {
  try { localStorage.setItem("dalil-reminders", JSON.stringify(st)); } catch { /* */ }
}
function sessionLine(data: Data, s: Session): { title: string; body: string } {
  const c = data.cases.find((x) => x.id === s.caseId);
  const client = c ? data.clients.find((x) => x.id === c.clientId)?.name : "";
  const title = [client, c?.subject].filter(Boolean).join(" — ") || "جلسة في المحكمة";
  const parts = [
    fmtDay.format(parseKey(s.date)),
    s.time ? `الساعة ${s.time}` : "",
    c?.court ?? "",
    s.courtroom ? `القاعة ${s.courtroom}` : "",
    c && fullCaseNumber(c) ? `الملف ${fullCaseNumber(c)}` : "",
  ].filter(Boolean);
  return { title, body: parts.join(" · ") };
}
/** كيصيفط الجلسات الجاية (90 نهار) لابليكاسيو الهاتف باش تجدول
    التنبيهات محلياً: نهار قبل الجلسة وصباحها. في المتصفح ما كيوقع والو. */
function syncReminders(data: Data | null, settings?: ReminderSettings) {
  if (demoActive()) return; // جلسات المثال ما تتجدولش في التيليفون
  const b = rawDalilBridge();
  if (!b || typeof b.scheduleReminders !== "function") return;
  const st = settings ?? loadReminderSettings();
  const today = toKey(new Date());
  const limit = addDaysKey(today, 90);
  const sessionItems = !data || data.locked || !st.enabled ? [] : activeSessions(data)
    .filter((s) => !s.done && s.date >= today && s.date <= limit)
    .map((s) => ({ id: s.id, date: s.date, time: s.time || "", ...sessionLine(data, s) }));
  // الآجال القانونية + أجل الملف + المهام: تنبيهات محلية في الـAPK
  // حتى إلا كان مسدود (الجدولة كتتجدد ملي يتحل ويتزامن).
  const extraItems = !data || data.locked || !st.enabled ? [] : [
    ...(data.deadlines || []).filter((d) => !d.done && !d.handledAt && d.date >= today)
      .map((d) => {
        const c = data.cases.find((x) => x.id === d.caseId);
        const client = c ? data.clients.find((x) => x.id === c.clientId)?.name ?? "" : "";
        return { id: 900000 + d.id, date: d.date, time: d.time || "23:59",
          title: `أجل ${d.kind} — ${client}`,
          body: `الأجل: ${fmtDay.format(parseKey(d.date))} ${d.time || ""}${c ? ` · ${c.subject}` : ""}` };
      }),
    ...activeCases(data).filter((c) => c.deadlineDate && !c.deadlineHandledAt && c.deadlineDate >= today)
      .map((c) => ({ id: 800000 + c.id, date: c.deadlineDate, time: c.deadlineTime || "23:59",
        title: `أجل الملف — ${data.clients.find((x) => x.id === c.clientId)?.name ?? ""}`,
        body: `${c.subject} · الأجل ${fmtDay.format(parseKey(c.deadlineDate))} ${c.deadlineTime}` })),
    ...visibleTasks(data).filter((t) => !t.done && !t.handledAt && t.date >= today)
      .map((t) => ({ id: 700000 + t.id, date: t.date, time: t.time || "23:59",
        title: `مهمة: ${t.title}`, body: `الأجل ${fmtDay.format(parseKey(t.date))} ${t.time || ""}` })),
  ];
  const items = [...sessionItems, ...extraItems];
  try {
    b.scheduleReminders(JSON.stringify({ ...st, weekBefore: true, items }));
  } catch { /* التنبيهات ماشي شرط باش تخدم الابليكاسيو */ }
}

/* ---------- ألوان الآجال: أخضر باقي الوقت، برتقالي 48 ساعة، أحمر 24/فات ---------- */
type DeadlineTone = "green" | "orange" | "red" | "done";
function dueMsOf(date: string, time?: string): number {
  if (!date) return Number.POSITIVE_INFINITY;
  const d = parseKey(date);
  const [hh = 23, mm = 59] = (time || "23:59").split(":").map(Number);
  d.setHours(hh, mm, 0, 0);
  return d.getTime();
}
function deadlineTone(date: string, time?: string, done?: boolean, handledAt?: number | null): DeadlineTone {
  if (done || handledAt) return "done";
  const left = dueMsOf(date, time) - Date.now();
  if (left <= 24 * 3600e3) return "red";
  if (left <= 48 * 3600e3) return "orange";
  return "green";
}
function dueLabel(date: string, time?: string, done?: boolean, handledAt?: number | null): string {
  if (done) return "تدار";
  if (handledAt) return "تعامل معاه الأستاذ";
  const left = dueMsOf(date, time) - Date.now();
  if (left < 0) return "فات الأجل!";
  if (left <= 24 * 3600e3) return "بقات 24 ساعة ولا قل";
  if (left <= 48 * 3600e3) return "بقات 48 ساعة ولا قل";
  if (left <= 7 * 24 * 3600e3) return "بقات سيمانة ولا قل";
  return "باقي الوقت";
}
const TONE_CLS: Record<DeadlineTone, string> = {
  green: "border-emerald-500 bg-emerald-500/10 text-emerald-300",
  orange: "border-orange-500 bg-orange-500/15 text-orange-300",
  red: "border-[var(--danger)] bg-[var(--danger-bg)] text-[var(--danger)]",
  done: "border-[var(--border)] bg-[var(--surface-alt)] text-[var(--dim)]",
};
function DeadlineBadge({ date, time, done, handledAt, prefix }: {
  date: string; time?: string; done?: boolean; handledAt?: number | null; prefix?: string;
}) {
  if (!date) return null;
  const tone = deadlineTone(date, time, done, handledAt);
  return (
    <span data-deadline-tone={tone}
      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm font-extrabold ${TONE_CLS[tone]}`}>
      <Icon d={I.clock} size={15} />
      {prefix ? `${prefix}: ` : ""}{fmtDayShort.format(parseKey(date))}{time ? ` ${time}` : ""} · {dueLabel(date, time, done, handledAt)}
    </span>
  );
}
function isPastDue(date: string, time?: string): boolean {
  return !!date && dueMsOf(date, time) < Date.now();
}

function monthSessions(data: Data, y: number, m: number): Session[] {
  const prefix = `${y}-${pad(m + 1)}-`;
  return activeSessions(data)
    .filter((s) => s.date.startsWith(prefix))
    .sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
}
function escHtml(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const escAttr = escHtml;
function safeFileUrl(url: string): string {
  return /^data:(image\/(jpeg|png|webp|gif)|application\/pdf);base64,[A-Za-z0-9+/=\s]+$/.test(url) ? url : "";
}
function monthSessionsHtml(data: Data, y: number, m: number): string {
  const list = monthSessions(data, y, m);
  const monthName = fmtMonth.format(new Date(y, m, 1));
  const rows = list.map((s) => {
    const c = data.cases.find((x) => x.id === s.caseId);
    const client = c ? data.clients.find((x) => x.id === c.clientId)?.name ?? "" : "";
    return `<tr><td>${escHtml(fmtDayShort.format(parseKey(s.date)))}</td>`
      + `<td>${escHtml(s.time || "—")}</td><td>${escHtml(client)}</td>`
      + `<td>${escHtml(c?.subject ?? "")}</td><td>${escHtml(c?.court ?? "")}</td>`
      + `<td>${escHtml(s.courtroom || "—")}</td>`
      + `<td dir="ltr">${escHtml(c ? fullCaseNumber(c) : "")}</td>`
      + `<td>${s.done ? "دازت" : ""}</td></tr>`;
  }).join("");
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">`
    + `<title>جلسات ${escHtml(monthName)}</title><style>`
    + `@page{size:A4 landscape;margin:12mm}body{font-family:sans-serif;color:#1b3a5c}`
    + `h1{text-align:center;font-size:22px}table{width:100%;border-collapse:collapse;font-size:14px}`
    + `th,td{border:1px solid #999;padding:6px;text-align:right}th{background:#1b3a5c;color:#fff}`
    + `</style></head><body><h1>جلسات شهر ${escHtml(monthName)} — دليل المحامي والكتّاب</h1>`
    + (list.length
      ? `<table><thead><tr><th>التاريخ</th><th>الساعة</th><th>الموكّل</th><th>القضية</th>`
        + `<th>المحكمة</th><th>القاعة</th><th>رقم الملف</th><th></th></tr></thead>`
        + `<tbody>${rows}</tbody></table>`
      : `<p style="text-align:center">ما كاينة حتى جلسة مرتبة هاد الشهر.</p>`)
    + `<script>window.onload=function(){window.print()}<\/script></body></html>`;
}
function monthSessionsText(data: Data, y: number, m: number): string {
  const list = monthSessions(data, y, m);
  const monthName = fmtMonth.format(new Date(y, m, 1));
  const lines = list.map((s) => {
    const { title, body } = sessionLine(data, s);
    return `${title}\n${body}${s.done ? " (دازت)" : ""}`;
  });
  return `جلسات شهر ${monthName} (${list.length})\n\n`
    + (lines.join("\n\n") || "ما كاينة حتى جلسة مرتبة هاد الشهر.");
}

/* ---------- بوابة مراجعة الطبع: كل طبع/PDF كيدوز من هنا ----------
   قبل ما تتولد ولا تتحل أي ورقة طبع: معاينة + خاص تعلم
   «راجعت المعلومات» عاد يتفعل زر «راجعت، خرّج PDF».
   والتنبيه كيتحقن في أسفل كل ورقة (صغير، ثابت في الطبع). */
let currentOfficeIdentity: { name: string; logo: string } = { name: "", logo: "" };
function withPrintFooter(html: string): string {
  const idn = currentOfficeIdentity;
  if ((idn.name || idn.logo) && !html.includes("dalil-office-identity")) {
    const logo = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(idn.logo)
      ? `<img src="${idn.logo}" alt="" style="max-height:18mm;max-width:45mm;object-fit:contain">` : "";
    const head = `<div class="dalil-office-identity" style="text-align:center;margin-bottom:6mm">${logo}`
      + (idn.name ? `<div style="font-size:16px;font-weight:bold;color:#1b3a5c">${escHtml(idn.name)}</div>` : "") + `</div>`;
    html = html.includes("<body>") ? html.replace("<body>", `<body>${head}`) : head + html;
    // ورقة A4: الهوية داخل .sheet ماشي فوق شريط الأدوات
    if (html.includes('class="sheet">')) {
      html = html.replace(head, "").replace('class="sheet">', `class="sheet">${head}`);
    }
  }
  if (html.includes(PRINT_FOOTER)) return html;
  const footer = `<footer class="dalil-print-footer">${PRINT_FOOTER}</footer>`
    + `<style>.dalil-print-footer{margin-top:10mm;padding-top:3mm;border-top:1px solid #999;`
    + `text-align:center;font-size:10px;line-height:1.6;color:#444;font-family:sans-serif}`
    + `@media print{.dalil-print-footer{position:fixed;bottom:0;left:0;right:0;margin:0;`
    + `background:#fff;font-size:8.5pt}}</style>`;
  return html.includes("</body>")
    ? html.replace("</body>", `${footer}</body>`)
    : html + footer;
}
interface PrintJob {
  title: string;
  previewHtml: string;
  note?: string;
  run: () => Promise<void> | void;
  onCancel?: () => void;
}
let printGateListener: ((job: PrintJob) => void) | null = null;
function requestPrintReview(job: PrintJob) {
  if (printGateListener) printGateListener(job);
  else job.onCancel?.(); // fail-closed: بلا شاشة مراجعة ما كيخرج والو
}
function reviewedExportText(title: string, text: string, run: () => Promise<void> | void): Promise<boolean> {
  return new Promise((resolve) => {
    requestPrintReview({
      title,
      previewHtml: `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escHtml(title)}</title></head><body><pre style="white-space:pre-wrap;font-family:sans-serif;line-height:1.8">${escHtml(text)}</pre></body></html>`,
      run: async () => { await run(); resolve(true); },
      onCancel: () => resolve(false),
    });
  });
}
/** الطريق الوحيد لورقة طبع HTML: مراجعة أولا، من بعد مشاركة/تنزيل. */
function reviewedPrintHtml(filename: string, html: string): Promise<string> {
  const withFooter = withPrintFooter(html);
  return new Promise((resolve) => {
    requestPrintReview({
      title: filename,
      previewHtml: withFooter,
      run: async () => {
        try {
          resolve(await shareOrDownloadHtml(filename, withFooter));
        } catch {
          resolve("");
        }
      },
      onCancel: () => resolve(""),
    });
  });
}
/** PDF أصلي مرفوع: ما نقدروش نطبعو التنبيه داخل صفحاتو الأصلية،
    كيخرج في صفحة غلاف فيها التنبيه والـPDF تحتها للطبع. */
function uploadedPdfWrapperHtml(file: ClientFile): string {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">`
    + `<title>${escHtml(file.title)}</title>`
    + `<style>@page{size:A4;margin:12mm}body{font-family:sans-serif;color:#1b3a5c;margin:0}`
    + `h1{text-align:center;font-size:20px}iframe{width:100%;height:82vh;border:1px solid #999}`
    + `@media print{iframe{height:245mm}}</style></head><body>`
    + `<h1>${escHtml(file.title)}</h1>`
    + `<iframe sandbox="allow-same-origin" src="${escAttr(safeFileUrl(file.url))}" title="${escAttr(file.title)}"></iframe>`
    + `<script>window.onload=function(){window.print()}<\/script></body></html>`;
}
function reviewedPrintUploadedPdf(file: ClientFile) {
  const wrapper = withPrintFooter(uploadedPdfWrapperHtml(file));
  requestPrintReview({
    title: file.title,
    previewHtml: wrapper,
    note: "هادا PDF أصلي مرفوع: التنبيه ما كيتحطش داخل صفحاتو الأصلية، غادي يخرج في صفحة الغلاف اللي معاه. راجع الصفحات قبل الطبع.",
    run: () => {
      const blob = new Blob([wrapper], { type: "text/html" });
      const url = URL.createObjectURL(blob);
      const w = window.open(url, "_blank", "noopener,noreferrer");
      if (!w) window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    },
  });
}
function PrintReviewGate() {
  const [job, setJob] = useState<PrintJob | null>(null);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    printGateListener = (j) => {
      setChecked(false);
      setJob(j);
    };
    return () => {
      printGateListener = null;
    };
  }, []);
  if (!job) return null;
  const preview = job.previewHtml.replace(/<script>[\s\S]*?<\/script>/g, "");
  return (
    <div
      className="fixed inset-0 z-[90] overflow-y-auto bg-[var(--bg)]"
      role="dialog"
      aria-modal="true"
      aria-label="مراجعة قبل الطبع"
    >
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-4 pb-safe pt-safe">
        <h2 className="pt-4 text-2xl font-extrabold text-[var(--text)]">راجع قبل ما تخرج PDF</h2>
        <p className="mt-1 truncate text-base font-semibold text-[var(--dim)]">{job.title}</p>
        {job.note && (
          <p className="mt-2 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-semibold text-[var(--text)]">
            {job.note}
          </p>
        )}
        <iframe
          sandbox=""
          title="معاينة الوثيقة قبل الطبع"
          srcDoc={preview}
          className="mt-3 min-h-[46vh] w-full flex-1 rounded-2xl border border-[var(--border)] bg-white"
        />
        <p className="mt-3 text-center text-sm font-semibold text-[var(--dim)]">{PRINT_FOOTER}</p>
        <label className="mt-3 flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border-2 border-[var(--border)] bg-[var(--surface)] px-4 text-lg font-bold text-[var(--text)]">
          <input
            type="checkbox"
            aria-label="راجعت المعلومات"
            className="h-7 w-7 shrink-0 accent-[var(--accent)]"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          راجعت المعلومات
        </label>
        <div className="mt-3 flex flex-col gap-3 pb-6">
          <button
            type="button"
            className={primaryBtn}
            disabled={!checked}
            onClick={() => {
              const run = job.run;
              setJob(null);
              void run();
            }}
          >
            <Icon d={I.printer} /> راجعت، خرّج PDF
          </button>
          <button
            type="button"
            className={ghostBtn}
            onClick={() => {
              job.onCancel?.();
              setJob(null);
            }}
          >
            رجع راجع
          </button>
        </div>
      </div>
    </div>
  );
}


const DOC_LABEL: Record<Doc["status"], string> = {
  missing: "ناقصة",
  received: "عندنا",
  filed: "تودعات",
};

/* ---------- icons (inline SVG) ---------- */
function Icon({ d, size = 24 }: { d: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

/** الميزان الذهبي اللي صيفطو المستخدم: على يمين ويسار العنوان مباشرة
    باش تبان الفخامة، متناظرين وبلا ما يزاحمو الأزرار. */
function ScalesImg({ flip = false, className = "" }: { flip?: boolean; className?: string }) {
  return (
    <span aria-hidden="true" className={`dalil-scales ${flip ? "dalil-scales-flip" : ""} ${className}`}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-full w-full">
        <path d="M12 3v18M8 21h8M12 6H6M12 6h6M6 6l-3 6a3.5 3.5 0 0 0 6 0L6 6zM18 6l-3 6a3.5 3.5 0 0 0 6 0L18 6z" />
      </svg>
    </span>
  );
}
const I = {
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  calendar:
    "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 3v4M16 3v4",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  users:
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  checkSquare: "M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
  plus: "M12 5v14M5 12h14",
  phone:
    "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.9a2 2 0 0 1-.5 2.1L8.1 10a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.9.5 2.9.7a2 2 0 0 1 1.6 2z",
  chevR: "M9 18l6-6-6-6",
  chevL: "M15 18l-6-6 6-6",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3",
  x: "M18 6 6 18M6 6l12 12",
  trash: "M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
  edit: "M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2",
  pin: "M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 13h6M9 17h6",
  scale:
    "M12 3v18M8 21h8M12 6l-6 0M12 6l6 0M6 6l-3 6a3.5 3.5 0 0 0 6 0L6 6zM18 6l-3 6a3.5 3.5 0 0 0 6 0L18 6z",
  back: "M19 12H5M12 19l-7-7 7-7",
  camera:
    "M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3",
  printer:
    "M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z",
  image:
    "M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5L5 21",
  check: "M20 6 9 17l-5-5",
  book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5",
  lock: "M5 11h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM8 11V7a4 4 0 0 1 8 0v4M12 15v2",
  archive: "M3 4h18v5H3zM5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4",
  settings:
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  bell: "M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  alert: "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
  home: "M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5M9 21v-6h6v6",
  user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  gavel: "M14.5 12.5l-8 8a2.1 2.1 0 1 1-3-3l8-8M16 16l6-6M8 8l6-6M9 7l8 8M21 11l-8-8",
};

/* ---------- small UI ---------- */
const inputCls =
  "w-full rounded-2xl border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base font-semibold text-[var(--text)] outline-none focus:border-[var(--brass-bright)]";
const labelCls = "mb-1 block text-sm font-semibold text-[var(--dim)]";
const primaryBtn =
  "flex min-h-14 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--brass-bright)] bg-[var(--accent)] px-5 text-lg font-extrabold text-[var(--on-accent)] shadow-[0_8px_20px_rgba(6,30,68,0.25)] disabled:opacity-50";
const ghostBtn =
  "flex min-h-12 items-center justify-center gap-2 rounded-full border-2 border-[var(--gold-line)] bg-[var(--surface)] px-4 text-base font-bold text-[var(--text)]";

/** دخول الديمو: التطبيق كامل بمعلومات مثال وهمية، كل زر خدام،
    والحفظ كيبقى محلي في هاد الجهاز بلا حساب حقيقي. */
function DemoEntryButton({ onDemo }: { onDemo: () => void }) {
  return (
    <div className="mt-5 rounded-3xl border-2 border-[var(--brass)] bg-[var(--brass-bg)] p-4">
      <button type="button" className={primaryBtn} onClick={onDemo}>
        <Icon d={I.search} /> شوف الديمو بمعلومات مثال
      </button>
      <p className="mt-2 text-center text-base font-semibold leading-relaxed text-[var(--text)]">
        دخل وشوف التطبيق كامل من الداخل: ملفات وموكّلين وجلسات وأتعاب مثال وهمية.
        برك على أي زر، زيد وعدل وحيد — كلشي كيبقى غير في هاد الجهاز وما كيمس حتى حساب حقيقي.
      </p>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <span className={labelCls}>{label}</span>
      {children}
    </div>
  );
}

const LAST_COURT_KEY = "ktb-last-court";

/** Pick a court from its own place: الابتدائية بوحدها، الاستئنافية
    بوحدها، التجارية بوحدها (وزيد الإدارية، قضاء الأسرة، النقض) —
    يختار النوع أولا، ومن بعد المدينة، بلا ما يقلب في لائحة طويلة
    مخلطة. Typing a city still searches every place at once. */
function CourtPicker({
  value,
  onChange,
  ariaLabel,
  allowCustom = false,
}: {
  value: string;
  onChange: (court: string) => void;
  ariaLabel: string;
  /** Task places may be somewhere else entirely, so typing counts there.
      Everywhere else the search text never replaces the picked court. */
  allowCustom?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [lastCourt, setLastCourt] = useState<string>(() => {
    try {
      return localStorage.getItem(LAST_COURT_KEY) ?? "";
    } catch {
      return "";
    }
  });
  /* The place showing now: the picked court's kind, else the last one
     used, else الابتدائية. */
  const [activeKind, setActiveKind] = useState<CourtKind>(
    () => courtKind(value) ?? courtKind(lastCourt) ?? "first",
  );
  const searching = (query ?? "").trim();
  /* Searching looks in every place; otherwise only the chosen place shows. */
  const groups = COURT_GROUPS.filter(
    (group) => searching || group.key === activeKind,
  )
    .map((group) => ({
      key: group.key,
      label: group.label,
      courts: searching
        ? group.courts.filter((court) => courtMatches(court, searching))
        : group.courts,
    }))
    .filter((group) => group.courts.length > 0);
  const found = groups.reduce((sum, group) => sum + group.courts.length, 0);

  const pick = (court: string) => {
    onChange(court);
    setLastCourt(court);
    try {
      if (!demoActive()) localStorage.setItem(LAST_COURT_KEY, court);
    } catch {
      /* private mode: the pick still counts */
    }
    setQuery(null);
    setOpen(false);
  };

  const courtButton = (court: string) => (
    <button
      key={court}
      type="button"
      aria-label={court}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => pick(court)}
      className={`flex min-h-12 w-full items-center px-4 py-2 text-right text-base ${
        court === value
          ? "bg-[var(--brass-bg)] font-bold text-[var(--text)]"
          : "text-[var(--text)]"
      }`}
    >
      {court}
    </button>
  );

  return (
    <div className="relative">
      <input
        aria-label={ariaLabel}
        className={`${inputCls} scroll-mt-3 pl-11`}
        value={query ?? value}
        placeholder={value || "اختار المحكمة: الابتدائية، الاستئنافية، التجارية…"}
        autoComplete="off"
        onFocus={(e) => {
          setOpen(true);
          setQuery("");
          const kind = courtKind(value);
          if (kind) setActiveKind(kind);
          /* Bring the field to the top so the places and the courts
             under it are all on screen, not below the fold. */
          const el = e.currentTarget;
          window.setTimeout(
            () => el.scrollIntoView({ block: "start", behavior: "smooth" }),
            50,
          );
        }}
        onClick={(e) => {
          /* Tapping the field again after a pick reopens the places,
             even though the field never lost focus. */
          if (!open) {
            setOpen(true);
            setQuery("");
            const kind = courtKind(value);
            if (kind) setActiveKind(kind);
            const el = e.currentTarget;
            window.setTimeout(
              () => el.scrollIntoView({ block: "start", behavior: "smooth" }),
              50,
            );
          }
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          if (allowCustom) onChange(e.target.value);
          setOpen(true);
        }}
        onBlur={() => {
          window.setTimeout(() => {
            setOpen(false);
            setQuery(null);
          }, 150);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setOpen(false);
            setQuery(null);
          }
        }}
      />
      {value && !open && (
        <button
          type="button"
          aria-label="مسح المحكمة"
          onClick={() => onChange("")}
          className="absolute left-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-lg text-[var(--dim)]"
        >
          <Icon d={I.x} size={20} />
        </button>
      )}
      {open && (
        <div className="absolute inset-x-0 top-full z-30 mt-2 flex max-h-[30rem] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-xl">
          <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface-alt)] p-3">
            <p className="mb-2 px-1 text-sm font-bold text-[var(--dim)]">
              {searching
                ? `لقينا ${found} محكمة`
                : "اختار نوع المحكمة أولا، ومن بعد المدينة — ولا قلب بالمدينة من الفوق"}
            </p>
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="نوع المحكمة">
              {COURT_GROUPS.map((group) => (
                <button
                  key={group.key}
                  type="button"
                  aria-label={group.label}
                  aria-pressed={!searching && activeKind === group.key}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setActiveKind(group.key);
                    setQuery("");
                  }}
                  className={`flex min-h-14 flex-col items-center justify-center rounded-xl px-1 py-1 text-base font-bold leading-tight ${
                    !searching && activeKind === group.key
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                  }`}
                >
                  {group.shortLabel}
                  <span className="text-sm font-semibold opacity-75">
                    {group.courts.length}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-y-auto">
            {!searching && lastCourt && lastCourt !== value && (
              <div>
                <p className="px-4 pb-1 pt-3 text-sm font-bold text-[var(--brass)]">
                  آخر محكمة تستعملات
                </p>
                {courtButton(lastCourt)}
              </div>
            )}
            {groups.map((group) => (
              <div key={group.key}>
                <p className="px-4 pb-1 pt-3 text-base font-bold text-[var(--brass)]">
                  {group.label} ({group.courts.length})
                </p>
                {group.courts.map(courtButton)}
              </div>
            ))}
            {found === 0 && (
              <p className="px-4 py-4 text-base text-[var(--dim)]">
                ما لقينا حتى محكمة بهاد الاسم. جرب غير المدينة
                {allowCustom ? "، ولا خلي البلاصة مكتوبة بيدك كيفما هي." : "."}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Badge({ tone, children }: { tone: "brass" | "danger" | "ok" | "dim"; children: ReactNode }) {
  const cls = {
    brass: "bg-[var(--brass-bg)] text-[var(--brass)]",
    danger: "bg-[var(--danger-bg)] text-[var(--danger)]",
    ok: "bg-[var(--ok-bg)] text-[var(--ok)]",
    dim: "bg-[var(--surface-alt)] text-[var(--dim)]",
  }[tone];
  return (
    <span className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-bold ${cls}`}>
      {children}
    </span>
  );
}

function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 mt-7 flex items-center justify-between gap-3">
      <h2 className="text-xl font-bold text-[var(--text)]">{children}</h2>
      {action}
    </div>
  );
}

function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[100dvh] w-full max-w-xl overflow-y-auto scroll-pb-44 rounded-t-3xl bg-[var(--bg)] px-5 pb-[calc(9rem+env(safe-area-inset-bottom))] pt-4">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-[var(--text)]">{title}</h2>
          <button
            type="button"
            aria-label="سد"
            onClick={onClose}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--text)]"
          >
            <Icon d={I.x} />
          </button>
        </div>
        {/* Extra bottom room so the last buttons clear the shell's own tab
            bar, which overlays the page bottom on phones. */}
        <div className="pb-10">{children}</div>
      </div>
    </div>
  );
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["all"] });
}

/* ---------- agenda rows ---------- */
function SessionRow({
  session,
  caseRow,
  client,
  onOpenCase,
}: {
  session: Session;
  caseRow?: CaseRow;
  client?: Client;
  onOpenCase: (id: number) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => caseRow && onOpenCase(caseRow.id)}
      className="flex w-full items-stretch gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-start"
    >
      <span className="flex w-16 shrink-0 flex-col items-center justify-center rounded-xl bg-[var(--accent)] px-1 py-2 text-[var(--on-accent)]">
        <Icon d={I.scale} size={22} />
        <span className="mt-1 text-sm font-bold" dir="ltr">
          {session.time || "جلسة"}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-lg font-bold text-[var(--text)]">
          {client?.name ?? "—"}
          {caseRow ? ` · ${caseRow.subject}` : ""}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-base text-[var(--dim)]">
          {caseRow?.court && (
            <span className="inline-flex items-center gap-1">
              <Icon d={I.pin} size={16} /> {caseRow.court}
            </span>
          )}
          {session.courtroom && <span>القاعة: {session.courtroom}</span>}
          {caseRow?.caseNumber && <span>رقم الملف: {caseRow.caseNumber}</span>}
        </span>
        {session.result && (
          <span className="mt-1 block text-base text-[var(--ok)]">{session.result}</span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        {session.done ? <Badge tone="ok">دازت</Badge>
          : <DeadlineBadge date={session.date} time={session.time} handledAt={session.handledAt} />}
      </span>
    </button>
  );
}

function TaskRow({
  task,
  caseRow,
  client,
  overdue,
  arrange,
  onToggle,
  onEdit,
  data,
}: {
  task: Task;
  caseRow?: CaseRow;
  client?: Client;
  overdue?: boolean;
  arrange: boolean;
  onToggle: (t: Task) => void;
  onEdit: (t: Task) => void;
  data?: Data;
}) {
  const teamSize = data?.office?.members.length ?? 1;
  const assignee = data ? memberName(data, task.assigneeId) : "";
  const doneBy = data ? memberName(data, task.doneById) : "";
  return (
    <div
      className={`flex items-center gap-3 rounded-2xl border p-3 ${
        overdue && !task.done
          ? "border-[var(--danger)] bg-[var(--danger-bg)]"
          : "border-[var(--border)] bg-[var(--surface)]"
      }`}
    >
      <button
        type="button"
        aria-label={task.done ? `رجع المهمة: ${task.title}` : `ساليت: ${task.title}`}
        onClick={() => onToggle(task)}
        className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 ${
          task.done
            ? "border-[var(--ok)] bg-[var(--ok)] text-white"
            : "border-[var(--brass)] bg-[var(--brass-bg)] text-[var(--brass)]"
        }`}
      >
        {task.done ? <Icon d={I.check} size={28} /> : <span className="text-sm font-bold">ساليت</span>}
      </button>
      <button
        type="button"
        onClick={() => arrange && onEdit(task)}
        className="min-w-0 flex-1 text-start"
        aria-label={arrange ? `عدل المهمة: ${task.title}` : task.title}
      >
        <span
          className={`block text-lg font-bold ${
            task.done ? "text-[var(--dim)] line-through" : "text-[var(--text)]"
          }`}
        >
          {task.title}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-base text-[var(--dim)]">
          {task.time && (
            <span className="inline-flex items-center gap-1">
              <Icon d={I.clock} size={16} /> <span dir="ltr">{task.time}</span>
            </span>
          )}
          {task.place && (
            <span className="inline-flex items-center gap-1">
              <Icon d={I.pin} size={16} /> {task.place}
            </span>
          )}
          {caseRow && <span>{client?.name} · {caseRow.subject}</span>}
          {overdue && !task.done && <span className="font-bold text-[var(--danger)]">فات الوقت</span>}
        </span>
        {task.notes && <span className="mt-0.5 block text-base text-[var(--dim)]">{task.notes}</span>}
        {teamSize > 1 && (
          <span className="mt-0.5 block text-base font-semibold text-[var(--brass)]">
            {task.assigneeId ? `مسندة لـ${assignee || "عضو"}` : "مسندة للكل"}
            {task.done && doneBy ? ` · سالاها ${doneBy}` : ""}
            {task.done && task.doneAt
              ? ` · ${fmtDayShort.format(new Date(task.doneAt))}`
              : ""}
          </span>
        )}
        {task.done && task.doneNote && (
          <span className="mt-0.5 block text-base text-[var(--ok)]">شنو دار: {task.doneNote}</span>
        )}
      </button>
    </div>
  );
}

/* ---------- forms ---------- */
function FormError({ msg }: { msg: string }) {
  if (!msg) return null;
  return (
    <p role="alert" className="rounded-xl bg-[var(--danger-bg)] px-4 py-3 text-base font-semibold text-[var(--danger)]">
      {msg}
    </p>
  );
}

function splitName(client?: Client): { first: string; last: string } {
  if (!client) return { first: "", last: "" };
  if (client.firstName || client.lastName) {
    return { first: client.firstName, last: client.lastName };
  }
  const parts = client.name.trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? "", last: parts.slice(1).join(" ") };
}

function ClientForm({ client, token, onClose }: { client?: Client; token: string; onClose: () => void }) {
  // البيسي: Ctrl/Cmd+K كيحط المؤشر في خانة البحث ديال الشاشة الحالية
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        const el = document.querySelector<HTMLInputElement>(
          'main input[placeholder*="قلب"], main input[type="search"]');
        if (el) { e.preventDefault(); el.focus(); el.select(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const invalidate = useInvalidate();
  const initial = splitName(client);
  const [firstName, setFirstName] = useState(initial.first);
  const [lastName, setLastName] = useState(initial.last);
  const [phone, setPhone] = useState(client?.phone ?? "");
  const [cin, setCin] = useState(client?.cin ?? "");
  const [address, setAddress] = useState(client?.address ?? "");
  const [notes, setNotes] = useState(client?.notes ?? "");
  const [clientType, setClientType] = useState(client?.clientType ?? "person");
  const [ice, setIce] = useState(client?.ice ?? "");
  const [email, setEmail] = useState(client?.email ?? "");
  const [conflict, setConflict] = useState("");
  const [conflictConfirmed, setConflictConfirmed] = useState(false);
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const [err, setErr] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.saveClient({
        clientRequestId, conflictConfirmed,
        token,
        id: client?.id ?? null,
        name: "",
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone,
        cin,
        address,
        notes,
        clientType,
        ice,
        email,
      }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
    onError: (e) => setErr(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!firstName.trim() && !lastName.trim()) return setErr("خاص الاسم والاسم العائلي ديال الموكّل");
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-semibold text-[var(--text)]">
        عمر بيانات الموكّل مرة وحدة، ومن بعد ملي تختارو في النماذج والوثائق غادي يلقى كلشي واجد بلا
        ما يعاود يكتب السميات.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="الاسم الشخصي *">
          <input {...FIELDS.saveClient.firstName} aria-label="الاسم الشخصي" className={inputCls} value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="مثال: محمد" />
        </Field>
        <Field label="الاسم العائلي *">
          <input {...FIELDS.saveClient.lastName} aria-label="الاسم العائلي" className={inputCls} value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="مثال: العلوي" />
        </Field>
      </div>
      <Field label="رقم الهاتف">
        <input {...FIELDS.saveClient.phone} aria-label="رقم الهاتف" className={inputCls} dir="ltr" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="06 00 00 00 00" />
      </Field>
      <Field label="رقم بطاقة التعريف (CIN)">
        <input {...FIELDS.saveClient.cin} aria-label="رقم بطاقة التعريف" className={inputCls} value={cin} onChange={(e) => setCin(e.target.value)} />
      </Field>
      <Field label="العنوان">
        <input {...FIELDS.saveClient.address} aria-label="العنوان" className={inputCls} value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="نوع الموكّل">
          <select aria-label="نوع الموكّل" className={inputCls} value={clientType} onChange={(e) => setClientType(e.target.value as "person" | "company")}>
            <option value="person">شخص</option>
            <option value="company">شركة</option>
          </select>
        </Field>
        <Field label="ICE (إلا شركة)">
          <input aria-label="ICE" className={inputCls} dir="ltr" value={ice} onChange={(e) => setIce(e.target.value)} />
        </Field>
      </div>
      <Field label="الإيميل">
        <input aria-label="الإيميل" className={inputCls} dir="ltr" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <button type="button" className="min-h-12 rounded-full border border-[var(--border)] px-4 font-bold text-[var(--text)]"
        onClick={async () => {
          try {
            const r = await api.checkConflict({ token, name: `${firstName} ${lastName}`.trim(), cin, ice, excludeClientId: client?.id ?? null });
            setConflict(r.matches.length
              ? `تنبيه تضارب/تكرار: ${r.matches.map((m) => `${m.name} (${m.reasons.join("، ")}) عندو ${m.cases} ملف`).join(" · ")}`
              : "ما كاين حتى موكّل بنفس الاسم/البطاقة/ICE.");
          } catch (e) { setErr((e as Error).message); }
        }}>
        قلب على تضارب المصالح
      </button>
      {conflict && <p className="rounded-2xl bg-[var(--brass-bg)] px-4 py-3 font-semibold text-[var(--text)]">{conflict}</p>}
      {conflict && conflict.includes("تنبيه") && (
        <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl bg-[var(--danger-bg)] px-4 font-bold text-[var(--danger)]">
          <input type="checkbox" className="h-7 w-7" checked={conflictConfirmed} onChange={(e) => setConflictConfirmed(e.target.checked)} />
          قلبت على التضارب/التكرار ومتأكد بغيت نحفظ
        </label>
      )}
      <Field label="ملاحظات">
        <textarea {...FIELDS.saveClient.notes} aria-label="ملاحظات" className={inputCls} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={save.isPending}>
        {client ? "حفظ التعديل" : "زيد الموكّل"}
      </button>
    </form>
  );
}

function CaseForm({
  data,
  caseRow,
  presetClientId,
  today,
  token,
  onClose,
  onCreated,
}: {
  data: Data;
  caseRow?: CaseRow;
  presetClientId?: number;
  today: string;
  token: string;
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const invalidate = useInvalidate();
  const [clientSel, setClientSel] = useState<string>(
    caseRow ? String(caseRow.clientId) : presetClientId ? String(presetClientId) : data.clients[0] ? String(data.clients[0].id) : "new",
  );
  const [newClientFirst, setNewClientFirst] = useState("");
  const [newClientLast, setNewClientLast] = useState("");
  const [newClientPhone, setNewClientPhone] = useState("");
  const [subject, setSubject] = useState(caseRow?.subject ?? "");
  const [caseSeq, setCaseSeq] = useState(caseRow?.caseSeq ?? "");
  const [caseCode, setCaseCode] = useState(caseRow?.caseCode ?? "");
  const [caseYear, setCaseYear] = useState(caseRow?.caseYear ?? "");
  const [court, setCourt] = useState(caseRow?.court ?? "");
  const [opponent, setOpponent] = useState(caseRow?.opponent ?? "");
  const [opponentLawyer, setOpponentLawyer] = useState(caseRow?.opponentLawyer ?? "");
  const [officeNumber, setOfficeNumber] = useState(caseRow?.officeNumber ?? "");
  const [chamber, setChamber] = useState(caseRow?.chamber ?? "");
  const [judge, setJudge] = useState(caseRow?.judge ?? "");
  const [stage, setStage] = useState(caseRow?.stage ?? "ابتدائي");
  const [conflict, setConflict] = useState("");
  const [conflictConfirmed, setConflictConfirmed] = useState(false);
  const [clientRequestId] = useState(() => crypto.randomUUID());
  const [caseRequestId] = useState(() => crypto.randomUUID());
  const [caseType, setCaseType] = useState(caseRow?.caseType ?? "مدني");
  const [status, setStatus] = useState<CaseRow["status"]>(caseRow?.status ?? "open");
  const isOwner = !!data.office?.isOwner;
  const restricted = !!data.office && !data.office.isOwner &&
    (data.office.myRole === "clerk" || data.office.myRole === "assistant");
  const [assignedSel, setAssignedSel] = useState<string>(
    caseRow?.assignedToId ? String(caseRow.assignedToId) : "",
  );
  const [notes, setNotes] = useState(caseRow?.notes ?? "");
  const [deadlineDate, setDeadlineDate] = useState(caseRow?.deadlineDate ?? "");
  const [deadlineTime, setDeadlineTime] = useState(caseRow?.deadlineTime ?? "");
  const [deadlineReason, setDeadlineReason] = useState("");
  const [confirmedPast, setConfirmedPast] = useState(false);
  const [sessionDate, setSessionDate] = useState("");
  const [sessionTime, setSessionTime] = useState("");
  const [err, setErr] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      let clientId = Number(clientSel);
      if (clientSel === "new") {
        const created = await api.saveClient({
          token, clientRequestId, conflictConfirmed,
          id: null,
          name: "",
          firstName: newClientFirst.trim(),
          lastName: newClientLast.trim(),
          phone: newClientPhone,
          cin: "",
          address: "",
          notes: "",
        });
        clientId = created.id;
      }
      const saved = await api.saveCase({
        token, clientRequestId: caseRequestId, conflictConfirmed,
        id: caseRow?.id ?? null,
        clientId,
        subject: subject.trim(),
        caseNumber:
          caseSeq.trim() && caseCode.trim() && caseYear.trim()
            ? `${caseSeq.trim()}/${caseCode.trim()}/${caseYear.trim()}`
            : (caseRow?.caseNumber ?? ""),
        caseSeq: caseSeq.trim(),
        caseCode: caseCode.trim(),
        caseYear: caseYear.trim(),
        court,
        opponent,
        opponentLawyer,
        officeNumber,
        chamber,
        judge,
        stage,
        caseType,
        status,
        notes,
        deadlineDate, deadlineTime,
        deadlineChangeReason: deadlineReason.trim(), confirmedPast,
        ...(isOwner ? { assignedToId: assignedSel ? Number(assignedSel) : null } : {}),
      });
      if (!caseRow && sessionDate) {
        await api.saveSession({
          token,
          id: null,
          caseId: saved.id,
          date: sessionDate,
          time: sessionTime,
          courtroom: "",
          result: "",
          done: false, confirmedPast,
        });
      }
      return saved.id;
    },
    onSuccess: (id) => {
      invalidate();
      onClose();
      if (!caseRow) onCreated(id);
    },
    onError: (e) => setErr(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (clientSel === "new" && !newClientFirst.trim() && !newClientLast.trim())
      return setErr("خاص الاسم والاسم العائلي ديال الموكّل الجديد");
    if (!subject.trim()) return setErr("خاص موضوع القضية");
    if (!!deadlineDate !== !!deadlineTime) return setErr("أجل الملف خاصو التاريخ والساعة بجوج");
    if (caseRow?.deadlineDate && (caseRow.deadlineDate !== deadlineDate || caseRow.deadlineTime !== deadlineTime) && !deadlineReason.trim())
      return setErr("تبديل ولا تحييد أجل الملف خاصو سبب يتسجل في سجل التغييرات");
    if (isPastDue(deadlineDate, deadlineTime) && !confirmedPast)
      return setErr("تنبيه: أجل الملف فايت ديجا — علم «عارف أنه فايت» إلا متأكد");
    if (sessionDate && !sessionTime) return setErr("أول جلسة خاصها ساعة واضحة");
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="الموكّل *">
        <select aria-label="الموكّل" className={inputCls} value={clientSel} onChange={(e) => setClientSel(e.target.value)}>
          {data.clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <option value="new">+ موكّل جديد</option>
        </select>
      </Field>
      {clientSel === "new" && (
        <div className="flex flex-col gap-4 rounded-2xl bg-[var(--surface-alt)] p-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="الاسم الشخصي *">
              <input {...FIELDS.saveClient.firstName} aria-label="الاسم الشخصي ديال الموكّل الجديد" className={inputCls} value={newClientFirst} onChange={(e) => setNewClientFirst(e.target.value)} />
            </Field>
            <Field label="الاسم العائلي *">
              <input {...FIELDS.saveClient.lastName} aria-label="الاسم العائلي ديال الموكّل الجديد" className={inputCls} value={newClientLast} onChange={(e) => setNewClientLast(e.target.value)} />
            </Field>
          </div>
          <Field label="هاتف الموكّل">
            <input {...FIELDS.saveClient.phone} aria-label="هاتف الموكّل" className={inputCls} dir="ltr" inputMode="tel" value={newClientPhone} onChange={(e) => setNewClientPhone(e.target.value)} />
          </Field>
        </div>
      )}
      <Field label="موضوع القضية *">
        <input {...FIELDS.saveCase.subject} aria-label="موضوع القضية" className={inputCls} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="مثال: طلاق، كراء، تعويض…" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="نوع القضية">
          <select aria-label="نوع القضية" className={inputCls} value={caseType} onChange={(e) => setCaseType(e.target.value)}>
            {CASE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <Field label="الحالة">
          <select aria-label="الحالة" className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as CaseRow["status"])}>
            <option value="open">جاري</option>
            <option value="judged">محفوظ/محكوم</option>
            <option value="closed">سالا</option>
          </select>
        </Field>
      </div>
      <Field label="المحكمة (الابتدائية، الاستئنافية، التجارية… كل وحدة في بلاصتها)">
        <CourtPicker ariaLabel="المحكمة" value={court} onChange={setCourt} />
      </Field>
      <Field label="رقم الملف الكامل في محاكم">
        <div className="grid grid-cols-3 gap-2">
          <label className="flex flex-col gap-1 text-base font-bold text-[var(--text)]">الرقم
            <input aria-label="الرقم الترتيبي ديال الملف" dir="ltr" className={`${inputCls} text-center`} inputMode="numeric" placeholder="125" value={caseSeq} onChange={(e) => setCaseSeq(e.target.value.replace(/\D/g, ""))} />
          </label>
          <label className="flex flex-col gap-1 text-base font-bold text-[var(--text)]">الرمز
            <input aria-label="رمز الملف" dir="ltr" className={`${inputCls} text-center`} inputMode="numeric" placeholder="1201" value={caseCode} onChange={(e) => setCaseCode(e.target.value.replace(/\D/g, ""))} />
          </label>
          <label className="flex flex-col gap-1 text-base font-bold text-[var(--text)]">السنة
            <input aria-label="سنة الملف" dir="ltr" className={`${inputCls} text-center`} inputMode="numeric" maxLength={4} placeholder="2026" value={caseYear} onChange={(e) => setCaseYear(e.target.value.replace(/\D/g, "").slice(0, 4))} />
          </label>
        </div>
        <p className="mt-1 text-base font-semibold text-[var(--dim)]">
          مثال: <span dir="ltr">125 / 1201 / 2026</span>
          {caseSeq && caseCode && caseYear ? <> · الرقم ديالك: <span dir="ltr">{caseSeq}/{caseCode}/{caseYear}</span></> : null}
        </p>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="الخصم">
          <input {...FIELDS.saveCase.opponent} aria-label="الخصم" className={inputCls} value={opponent}
            onChange={(e) => setOpponent(e.target.value)}
            onBlur={async () => {
              if (!opponent.trim()) return setConflict("");
              try {
                const r = await api.checkConflict({ token, name: opponent.trim(), cin: "", ice: "", excludeClientId: null });
                setConflict(r.matches.length
                  ? `تضارب مصالح: الخصم «${opponent.trim()}» هو موكّل قديم عندك (${r.matches.map((m) => `${m.name}، ${m.cases} ملف`).join(" · ")})`
                  : "");
              } catch { setConflict(""); }
            }} />
        </Field>
        <Field label="محامي الخصم">
          <input aria-label="محامي الخصم" className={inputCls} value={opponentLawyer} onChange={(e) => setOpponentLawyer(e.target.value)} />
        </Field>
      </div>
      {conflict && <p className="rounded-2xl bg-[var(--danger-bg)] px-4 py-3 font-bold text-[var(--danger)]">{conflict}</p>}
      {conflict && (
        <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl bg-[var(--danger-bg)] px-4 font-bold text-[var(--danger)]">
          <input type="checkbox" className="h-7 w-7" checked={conflictConfirmed} onChange={(e) => setConflictConfirmed(e.target.checked)} />
          قلبت على تضارب المصالح ومتأكد بغيت نحفظ
        </label>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="رقم المكتب">
          <input aria-label="رقم المكتب" className={inputCls} value={officeNumber} onChange={(e) => setOfficeNumber(e.target.value)} placeholder="مثال: 2026/45" />
        </Field>
        <Field label="المرحلة">
          <select aria-label="المرحلة" className={inputCls} value={stage} onChange={(e) => setStage(e.target.value)}>
            {["ابتدائي", "استئناف", "نقض", "تنفيذ"].map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </Field>
        <Field label="الشعبة">
          <input aria-label="الشعبة" className={inputCls} value={chamber} onChange={(e) => setChamber(e.target.value)} />
        </Field>
        <Field label="القاضي المقرر">
          <input aria-label="القاضي المقرر" className={inputCls} value={judge} onChange={(e) => setJudge(e.target.value)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <Field label="أجل الملف (التاريخ)">
          <input aria-label="تاريخ أجل الملف" type="date" className={inputCls} value={deadlineDate} onChange={(e) => setDeadlineDate(e.target.value)} />
        </Field>
        <Field label="أجل الملف (الساعة)">
          <input aria-label="ساعة أجل الملف" type="time" className={inputCls} value={deadlineTime} onChange={(e) => setDeadlineTime(e.target.value)} />
        </Field>
        {deadlineDate && <div className="col-span-2"><DeadlineBadge date={deadlineDate} time={deadlineTime} prefix="أجل الملف" /></div>}
        {caseRow?.deadlineDate && (caseRow.deadlineDate !== deadlineDate || caseRow.deadlineTime !== deadlineTime) && (
          <div className="col-span-2">
            <Field label="علاش تبدل ولا تحيد الأجل؟ * (يتسجل في سجل التغييرات)">
              <input aria-label="سبب تبديل أجل الملف" className={inputCls} value={deadlineReason} onChange={(e) => setDeadlineReason(e.target.value)} placeholder="مثال: تأجل بقرار المحكمة" />
            </Field>
          </div>
        )}
        {isPastDue(deadlineDate, deadlineTime) && (
          <label className="col-span-2 flex min-h-12 cursor-pointer items-center gap-3 rounded-xl bg-[var(--danger-bg)] px-4 font-bold text-[var(--danger)]">
            <input type="checkbox" className="h-7 w-7" checked={confirmedPast} onChange={(e) => setConfirmedPast(e.target.checked)} />
            تنبيه: هاد الأجل فايت ديجا — عارف أنه فايت وبغيت نسجلو
          </label>
        )}
      </div>
      {!caseRow && (
        <div className="grid grid-cols-2 gap-3 rounded-2xl bg-[var(--brass-bg)] p-4">
          <Field label="أول جلسة (اختياري)">
            <input aria-label="تاريخ أول جلسة" type="date" className={inputCls} min={today} value={sessionDate} onChange={(e) => setSessionDate(e.target.value)} />
          </Field>
          <Field label="وقت الجلسة">
            <input aria-label="وقت أول جلسة" type="time" className={inputCls} value={sessionTime} onChange={(e) => setSessionTime(e.target.value)} />
          </Field>
        </div>
      )}
      {isOwner && (data.office?.members.length ?? 1) > 1 && (
        <Field label="مسند لمن؟ (الكاتب/المساعد كيشوف غير الملفات المسندة ليه)">
          <select aria-label="إسناد الملف" className={inputCls} value={assignedSel}
            onChange={(e) => setAssignedSel(e.target.value)}>
            <option value="">بلا إسناد (غير مول المكتب)</option>
            {data.office!.members.filter((m) => !m.isOwner).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {TEAM_ROLE_LABEL[m.teamRole]}
              </option>
            ))}
          </select>
        </Field>
      )}
      {restricted && !caseRow && (
        <p className="rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-semibold text-[var(--text)]">
          هاد الملف غادي يتسند ليك انت نيشان باش تقدر تخدم عليه.
        </p>
      )}
      <Field label="ملاحظات">
        <textarea {...FIELDS.saveCase.notes} aria-label="ملاحظات الملف" className={inputCls} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={save.isPending}>
        {caseRow ? "حفظ التعديل" : "زيد الملف"}
      </button>
    </form>
  );
}

function SessionForm({
  caseId,
  session,
  today,
  token,
  onClose,
}: {
  caseId: number;
  session?: Session;
  today: string;
  token: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const [date, setDate] = useState(session?.date ?? today);
  const [time, setTime] = useState(session?.time ?? "");
  const [courtroom, setCourtroom] = useState(session?.courtroom ?? "");
  const [result, setResult] = useState(session?.result ?? "");
  const [postponeReason, setPostponeReason] = useState(session?.postponeReason ?? "");
  const [done, setDone] = useState(session?.done ?? false);
  const [changeReason, setChangeReason] = useState("");
  const [confirmedPast, setConfirmedPast] = useState(false);
  const [err, setErr] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.saveSession({ token, id: session?.id ?? null, caseId, date, time, courtroom, result, done, postponeReason, changeReason: changeReason.trim(), confirmedPast }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
    onError: (e) => setErr(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!date) return setErr("خاص تاريخ الجلسة");
    if (!time) return setErr("الجلسة خاصها ساعة واضحة مع التاريخ");
    if (session && (session.date !== date || session.time !== time) && !changeReason.trim())
      return setErr("تبديل تاريخ ولا ساعة الجلسة خاصو سبب يتسجل في سجل التغييرات");
    if (!done && isPastDue(date, time) && !confirmedPast)
      return setErr("تنبيه: تاريخ الجلسة فايت ديجا — علم «عارف أنه فايت» إلا متأكد");
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="تاريخ الجلسة *">
          <input aria-label="تاريخ الجلسة" type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="الوقت *">
          <input aria-label="وقت الجلسة" type="time" className={inputCls} value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
      </div>
      {date && <DeadlineBadge date={date} time={time} done={done} prefix="الجلسة" />}
      {session && (session.date !== date || session.time !== time) && (
        <Field label="علاش تبدل تاريخ/ساعة الجلسة؟ * (يتسجل في سجل التغييرات)">
          <input aria-label="سبب تبديل الجلسة" className={inputCls} value={changeReason} onChange={(e) => setChangeReason(e.target.value)} placeholder="مثال: تأجلت بقرار المحكمة" />
        </Field>
      )}
      {!done && isPastDue(date, time) && (
        <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl bg-[var(--danger-bg)] px-4 font-bold text-[var(--danger)]">
          <input type="checkbox" className="h-7 w-7" checked={confirmedPast} onChange={(e) => setConfirmedPast(e.target.checked)} />
          تنبيه: هاد التاريخ فايت ديجا — عارف أنه فايت وبغيت نسجلو
        </label>
      )}
      <Field label="القاعة">
        <input {...FIELDS.saveSession.courtroom} aria-label="القاعة" className={inputCls} value={courtroom} onChange={(e) => setCourtroom(e.target.value)} placeholder="مثال: قاعة 3" />
      </Field>
      <Field label="شنو وقع / القرار">
        <textarea {...FIELDS.saveSession.result} aria-label="شنو وقع في الجلسة" className={inputCls} rows={3} value={result} onChange={(e) => setResult(e.target.value)} placeholder="مثال: تأجلت لاستكمال الوثائق" />
      </Field>
      <Field label="إلا تأجلت، لأش؟ (سبب التأجيل)">
        <input aria-label="سبب التأجيل" className={inputCls} value={postponeReason} onChange={(e) => setPostponeReason(e.target.value)} placeholder="مثال: تأجلت لاستكمال الوثائق / غياب الخصم" />
      </Field>
      <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl bg-[var(--surface)] px-4 text-lg font-semibold text-[var(--text)]">
        <input type="checkbox" className="h-7 w-7 accent-[var(--ok)]" checked={done} onChange={(e) => setDone(e.target.checked)} />
        الجلسة دازت
      </label>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={save.isPending}>
        {session ? "حفظ التعديل" : "زيد الجلسة"}
      </button>
    </form>
  );
}

function TaskForm({
  data,
  task,
  presetDate,
  presetCaseId,
  today,
  token,
  onClose,
}: {
  data: Data;
  task?: Task;
  presetDate?: string;
  presetCaseId?: number;
  today: string;
  token: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const [title, setTitle] = useState(task?.title ?? "");
  const [date, setDate] = useState(task?.date ?? presetDate ?? today);
  const [time, setTime] = useState(task?.time ?? "");
  const [place, setPlace] = useState(task?.place ?? "");
  const [caseSel, setCaseSel] = useState<string>(
    task?.caseId ? String(task.caseId) : presetCaseId ? String(presetCaseId) : "",
  );
  const [notes, setNotes] = useState(task?.notes ?? "");
  const [assigneeSel, setAssigneeSel] = useState<string>(
    task?.assigneeId ? String(task.assigneeId) : "",
  );
  const [changeReason, setChangeReason] = useState("");
  const [confirmedPast, setConfirmedPast] = useState(false);
  const [err, setErr] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.saveTask({
        id: task?.id ?? null,
        title: title.trim(),
        date,
        time,
        place,
        caseId: caseSel ? Number(caseSel) : null,
        notes,
        assigneeId: assigneeSel ? Number(assigneeSel) : null,
        done: task?.done ?? false,
        changeReason: changeReason.trim(), confirmedPast,
        token,
      }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
    onError: (e) => setErr(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setErr("خاص شنو غادي تدير");
    if (!date) return setErr("خاص التاريخ");
    if (task && (task.date !== date || task.time !== time) && !changeReason.trim())
      return setErr("تبديل أجل المهمة خاصو سبب يتسجل في سجل التغييرات");
    if (!task?.done && isPastDue(date, time || "23:59") && !confirmedPast)
      return setErr("تنبيه: أجل المهمة فايت ديجا — علم «عارف أنه فايت» إلا متأكد");
    save.mutate();
  };
  const clientName = (id: number) => data.clients.find((c) => c.id === id)?.name ?? "";
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="شنو غادي يدير؟ *">
        <input {...FIELDS.saveTask.title} aria-label="شنو غادي يدير" className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثال: يجيب نسخة الحكم من المحكمة" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="النهار *">
          <input aria-label="نهار المهمة" type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="الوقت">
          <input aria-label="وقت المهمة" type="time" className={inputCls} value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
      </div>
      <div className="flex gap-2">
        {[
          ["اليوم", today],
          ["غدا", addDaysKey(today, 1)],
          ["بعد غدا", addDaysKey(today, 2)],
        ].map(([label, key]) => (
          <button
            key={key}
            type="button"
            onClick={() => setDate(key ?? today)}
            className={`min-h-12 flex-1 rounded-2xl text-base font-bold ${
              date === key
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "bg-[var(--surface-alt)] text-[var(--text)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {date && <DeadlineBadge date={date} time={time || "23:59"} done={task?.done} handledAt={task?.handledAt} prefix="أجل المهمة" />}
      {task && (task.date !== date || task.time !== time) && (
        <Field label="علاش تبدل أجل المهمة؟ * (يتسجل في سجل التغييرات)">
          <input aria-label="سبب تبديل أجل المهمة" className={inputCls} value={changeReason} onChange={(e) => setChangeReason(e.target.value)} />
        </Field>
      )}
      {!task?.done && isPastDue(date, time || "23:59") && (
        <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl bg-[var(--danger-bg)] px-4 font-bold text-[var(--danger)]">
          <input type="checkbox" className="h-7 w-7" checked={confirmedPast} onChange={(e) => setConfirmedPast(e.target.checked)} />
          تنبيه: هاد الأجل فايت ديجا — عارف أنه فايت وبغيت نسجلو
        </label>
      )}
      <Field label="فين؟ (اختار المحكمة من بلاصتها: الابتدائية، الاستئنافية، التجارية… ولا كتب بلاصة أخرى)">
        <CourtPicker ariaLabel="فين" value={place} onChange={setPlace} allowCustom />
      </Field>
      <Field label="مرتبطة بملف؟ (اختياري)">
        <select aria-label="الملف المرتبط" className={inputCls} value={caseSel} onChange={(e) => setCaseSel(e.target.value)}>
          <option value="">بلا ملف</option>
          {data.cases.map((c) => (
            <option key={c.id} value={c.id}>
              {clientName(c.clientId)} · {c.subject}
            </option>
          ))}
        </select>
      </Field>
      {(data.office?.members.length ?? 1) > 1 && (
        <Field label="لمن غادي تمشي هاد المهمة؟">
          <select aria-label="لمن مسندة المهمة" className={inputCls} value={assigneeSel} onChange={(e) => setAssigneeSel(e.target.value)}>
            <option value="">للكل</option>
            {data.office!.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {TEAM_ROLE_LABEL[m.teamRole]}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="ملاحظات">
        <textarea {...FIELDS.saveTask.notes} aria-label="ملاحظات المهمة" className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={save.isPending}>
        {task ? "حفظ التعديل" : "زيد المهمة"}
      </button>
    </form>
  );
}

/** تعليم مهمة الفريق سالات مع كتابة شنو دار العضو، باش مول المكتب
    يشوف التقدم بلا ما يعيط ليه. */
function CompleteTaskForm({
  task,
  token,
  onClose,
}: {
  task: Task;
  token: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const [doneNote, setDoneNote] = useState("");
  const [err, setErr] = useState("");
  const save = useMutation({
    mutationFn: () => api.toggleTask({ id: task.id, done: true, doneNote: doneNote.trim(), token }),
    onSuccess: () => { invalidate(); onClose(); },
    onError: (e) => setErr(e.message),
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}
    >
      <p className="text-lg font-bold text-[var(--text)]">{task.title}</p>
      <Field label="شنو درتي؟ (كيشوفها مول المكتب)">
        <textarea
          aria-label="شنو درتي في المهمة"
          className={inputCls}
          rows={3}
          value={doneNote}
          onChange={(e) => setDoneNote(e.target.value)}
          placeholder="مثال: جبت نسخة الحكم وحطيتها في الملف"
        />
      </Field>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={save.isPending}>
        <Icon d={I.check} /> ساليت المهمة
      </button>
    </form>
  );
}

function DocumentForm({
  caseId,
  doc,
  token,
  onClose,
}: {
  caseId: number;
  doc?: Doc;
  token: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const [name, setName] = useState(doc?.name ?? "");
  const [status, setStatus] = useState<Doc["status"]>(doc?.status ?? "missing");
  const [notes, setNotes] = useState(doc?.notes ?? "");
  const [err, setErr] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api.saveDocument({ token, id: doc?.id ?? null, caseId, name: name.trim(), status, notes }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
    onError: (e) => setErr(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setErr("خاص اسم الوثيقة");
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="اسم الوثيقة *">
        <input {...FIELDS.saveDocument.name} aria-label="اسم الوثيقة" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {!doc && (
        <div className="flex flex-wrap gap-2">
          {DOC_SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setName(s)}
              className="min-h-11 rounded-full bg-[var(--surface-alt)] px-4 text-base font-semibold text-[var(--text)]"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      <Field label="الحالة">
        <div className="grid grid-cols-3 gap-2">
          {(Object.keys(DOC_LABEL) as Doc["status"][]).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => setStatus(s)}
              className={`min-h-14 rounded-2xl text-lg font-bold ${
                status === s
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "bg-[var(--surface-alt)] text-[var(--text)]"
              }`}
            >
              {DOC_LABEL[s]}
            </button>
          ))}
        </div>
      </Field>
      <Field label="ملاحظات">
        <textarea {...FIELDS.saveDocument.notes} aria-label="ملاحظات الوثيقة" className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={save.isPending}>
        {doc ? "حفظ التعديل" : "زيد الوثيقة"}
      </button>
    </form>
  );
}

/* ---------- shared view props ---------- */
type VP = {
  data: Data;
  today: string;
  arrange: boolean;
  switchToArrange: () => void;
  token: string;
  openCase: (id: number) => void;
  openClient: (id: number) => void;
  openFile: (file: ClientFile, group: ClientFile[]) => void;
  setSheet: (s: Sheet) => void;
  toggleTask: (t: Task) => void;
  confirmDelete: (label: string, fn: (reason: string) => Promise<unknown>, requireReason?: boolean) => void;
  goTab: (t: Tab) => void;
};

function maps(data: Data) {
  return {
    clientById: new Map(data.clients.map((c) => [c.id, c])),
    caseById: new Map(data.cases.map((c) => [c.id, c])),
  };
}

function AgendaDay({ vp, date, emptyText }: { vp: VP; date: string; emptyText: string }) {
  const { clientById, caseById } = maps(vp.data);
  const archivedIds = archivedCaseIds(vp.data);
  const sessions = activeSessions(vp.data).filter((s) => s.date === date);
  const tasks = visibleTasks(vp.data).filter(
    (t) => t.date === date && !(t.caseId && archivedIds.has(t.caseId)),
  );
  if (sessions.length === 0 && tasks.length === 0) {
    return (
      <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
        {emptyText}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {sessions.map((s) => {
        const c = caseById.get(s.caseId);
        return (
          <SessionRow
            key={`s${s.id}`}
            session={s}
            caseRow={c}
            client={c ? clientById.get(c.clientId) : undefined}
            onOpenCase={vp.openCase}
          />
        );
      })}
      {tasks.map((t) => {
        const c = t.caseId ? caseById.get(t.caseId) : undefined;
        return (
          <TaskRow
            key={`t${t.id}`}
            task={t}
            caseRow={c}
            client={c ? clientById.get(c.clientId) : undefined}
            overdue={t.date < vp.today}
            arrange={vp.arrange}
            onToggle={vp.toggleTask}
            onEdit={(task) => vp.setSheet({ kind: "task", task })}
            data={vp.data}
          />
        );
      })}
    </div>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-14 shrink-0 items-center gap-1 rounded-full border-2 border-[var(--brass-bright)] bg-[var(--accent)] px-5 text-lg font-bold text-[var(--on-accent)] shadow-sm"
    >
      <Icon d={I.plus} size={22} /> {label}
    </button>
  );
}

/* في وضع المشاهدة أزرار الإضافة مخفية، لذلك كل صفحة فيها إضافة
   كتبين هاد الرسالة مع زر تبديل مباشر، باش حتى زر ما يطير بلا تفسير. */
function ViewModeNotice({ vp }: { vp: VP }) {
  if (vp.arrange) return null;
  return (
    <div className="mt-4 flex flex-col gap-3 rounded-3xl border-2 border-[var(--brass)] bg-[var(--brass-bg)] p-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-lg font-bold text-[var(--text)]">
        انت في وضع مشاهدة
        <span className="block text-base font-semibold text-[var(--dim)]">
          أزرار الإضافة والتعديل ما كتبانش في هاد الوضع.
        </span>
      </p>
      <button
        type="button"
        onClick={vp.switchToArrange}
        className="flex min-h-14 shrink-0 items-center justify-center gap-2 rounded-full border-2 border-[var(--brass-bright)] bg-[var(--accent)] px-5 text-lg font-bold text-[var(--on-accent)] shadow-sm"
      >
        بدّل لوضع تعديل
      </button>
    </div>
  );
}

/* ---------- لوحة البيسي (كوبي كولي على صورة المالك، معطيات حقيقية فقط) ---------- */
function DesktopDashboard({ vp }: { vp: VP }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "open" | "waiting" | "upcoming" | "closed">("all");
  const { clientById, caseById } = maps(vp.data);
  const all = vp.data.cases;
  const active = activeCases(vp.data);
  const upcoming = activeSessions(vp.data).filter((s) => s.date >= vp.today && !s.done)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time || "").localeCompare(b.time || ""));
  const waiting = active.filter((c) => c.status !== "open" || !nextSession(vp.data, c.id, vp.today));
  const stats = [
    { icon: I.folder, fr: "Total Dossiers", ar: "مجموع الملفات", n: all.length, sub: `${active.length} نشيط`, tab: "cases" as Tab },
    { icon: I.clock ?? I.calendar, fr: "Dossiers en cours", ar: "قيد المعالجة", n: active.filter((c) => c.status === "open").length, sub: `${vp.data.clients.length} موكّل`, tab: "cases" as Tab },
    { icon: I.gavel, fr: "Prochaines audiences", ar: "الجلسات القادمة", n: upcoming.length, sub: upcoming[0] ? `الجاية ${upcoming[0].date}` : "ما كاينة حتى جلسة", tab: "planning" as Tab },
    { icon: I.alert, fr: "En attente", ar: "في انتظار", n: waiting.length, sub: "خاصها متابعة", tab: "deadlines" as Tab },
  ];
  const rows = all
    .filter((c) => filter === "all" ? true
      : filter === "open" ? (!c.archived && c.status === "open")
      : filter === "waiting" ? waiting.includes(c)
      : filter === "upcoming" ? !!nextSession(vp.data, c.id, vp.today)
      : (c.archived || c.status === "closed"))
    .filter((c) => `${clientById.get(c.clientId)?.name ?? ""} ${c.subject} ${c.caseNumber} ${c.court}`.includes(q.trim()))
    .sort((a, b) => (nextSession(vp.data, a.id, vp.today)?.date ?? "9999").localeCompare(nextSession(vp.data, b.id, vp.today)?.date ?? "9999"))
    .slice(0, 10);
  const members = vp.data.office?.members ?? [];
  const alerts = [
    ...upcoming.slice(0, 3).map((s) => ({ t: "جلسة جاية", b: `${caseById.get(s.caseId)?.subject ?? ""} — ${s.date} ${s.time || ""}`, tab: "planning" as Tab })),
    ...(vp.data.deadlines || []).filter((d) => !d.done).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3)
      .map((d) => ({ t: "أجل", b: `${caseById.get(d.caseId)?.subject ?? ""} — ${d.date}`, tab: "deadlines" as Tab })),
    ...vp.data.documents.filter((d) => d.status === "missing").slice(0, 2)
      .map((d) => ({ t: "وثيقة ناقصة", b: d.name, tab: "docs" as Tab })),
  ].slice(0, 5);
  const byType = new Map<string, number>();
  for (const c of all) byType.set(c.caseType || "أخرى", (byType.get(c.caseType || "أخرى") ?? 0) + 1);
  const typeRows = [...byType.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const months: { label: string; n: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(); d.setMonth(d.getMonth() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    months.push({ label: d.toLocaleDateString("fr-MA", { month: "short" }),
      n: vp.data.sessions.filter((s) => s.date.startsWith(key)).length });
  }
  const maxMonth = Math.max(1, ...months.map((m) => m.n));
  return (
    <div className="baron-desktop" dir="rtl">
      <div className="baron-desk-top">
        <div className="baron-desk-search">
          <Icon d={I.search} size={20} />
          <input aria-label="قلب على ملف ولا موكّل" placeholder="قلب على ملف، موكّل، رقم… (Ctrl+K)"
            value={q} onChange={(e) => setQ(e.target.value)} />
          <kbd>Ctrl K</kbd>
        </div>
        <span className="baron-desk-lang">FR | ع</span>
        <span className="baron-desk-date">{fmtDay.format(parseKey(vp.today))}</span>
        {vp.arrange && <button type="button" className="baron-desk-new" onClick={() => vp.setSheet({ kind: "case" })}>+ ملف جديد</button>}
      </div>
      <p className="baron-desk-crumb">الرئيسية / الملفات</p>
      <h1 className="baron-desk-title">Gestion des Dossiers <span>تدبير ملفات القضايا</span></h1>
      <p className="baron-desk-sub">تتبع وتنظيم جميع الملفات في طور المعالجة</p>
      <div className="baron-desk-grid">
        <div className="baron-desk-main">
          <div className="baron-desk-stats">
            {stats.map((s) => (
              <button key={s.fr} type="button" className="baron-desk-stat" onClick={() => vp.goTab(s.tab)}>
                <span className="baron-desk-stat-icon"><Icon d={s.icon} size={26} /></span>
                <span className="baron-desk-stat-label">{s.fr}<small>{s.ar}</small></span>
                <strong>{s.n}</strong><em>{s.sub}</em>
              </button>
            ))}
          </div>
          <div className="baron-desk-filters" role="group" aria-label="تصفية الملفات">
            {([["all", `الكل (${all.length})`], ["open", "قيد المعالجة"], ["waiting", "في انتظار"],
               ["upcoming", "جلسات جاية"], ["closed", "منتهية"]] as const).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
                className={filter === k ? "baron-desk-chip-on" : "baron-desk-chip"}>{label}</button>
            ))}
          </div>
          <div className="baron-desk-tablewrap">
            <table className="baron-desk-table">
              <thead><tr><th>رقم الملف</th><th>الموكّل</th><th>القضية / الموضوع</th><th>النوع</th>
                <th>المحكمة</th><th>الجلسة الجاية</th><th>الحالة</th><th>المكلف</th></tr></thead>
              <tbody>
                {rows.map((c) => {
                  const ns = nextSession(vp.data, c.id, vp.today);
                  const assignee = members.find((m) => m.id === c.assignedToId);
                  return (
                    <tr key={c.id} onClick={() => vp.openCase(c.id)} tabIndex={0}
                      onKeyDown={(e) => { if (e.key === "Enter") vp.openCase(c.id); }}>
                      <td className="baron-desk-num">{c.caseNumber || "—"}</td>
                      <td>{clientById.get(c.clientId)?.name ?? "—"}</td>
                      <td>{c.subject}</td>
                      <td><span className="baron-desk-tag">{c.caseType || "—"}</span></td>
                      <td>{c.court || "—"}</td>
                      <td>{ns ? `${ns.date} ${ns.time || ""}` : "—"}</td>
                      <td><span className={`baron-desk-status ${c.archived || c.status === "closed" ? "is-closed" : c.status === "open" ? "is-open" : "is-wait"}`}>
                        {c.archived ? "منتهي" : c.status === "open" ? "قيد المعالجة" : c.status === "judged" ? "محكوم" : "مسدود"}</span></td>
                      <td>{assignee?.name ?? "—"}</td>
                    </tr>
                  );
                })}
                {rows.length === 0 && <tr><td colSpan={8} className="baron-desk-empty">ما كاين حتى ملف بهاد التصفية</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="baron-desk-charts">
            <section className="baron-desk-card">
              <h2>التوزيع حسب النوع</h2>
              {typeRows.map(([t, n]) => (
                <p key={t} className="baron-desk-bar"><span>{t}</span>
                  <i style={{ width: `${all.length ? Math.round((n / all.length) * 100) : 0}%` }} />
                  <b>{all.length ? Math.round((n / all.length) * 100) : 0}%</b></p>
              ))}
              {typeRows.length === 0 && <p className="baron-desk-empty">ما كاين حتى ملف بعد</p>}
            </section>
            <section className="baron-desk-card">
              <h2>الجلسات في الشهور الأخيرة</h2>
              <div className="baron-desk-cols">
                {months.map((m) => (
                  <span key={m.label}><i style={{ height: `${Math.max(4, (m.n / maxMonth) * 100)}%` }} /><small>{m.label}</small><b>{m.n}</b></span>
                ))}
              </div>
            </section>
            <section className="baron-desk-card">
              <h2>آخر نشاط</h2>
              {(vp.data.audit || []).slice(0, 5).map((a) => (
                <p key={a.id} className="baron-desk-activity">{a.actorName} — {a.action}
                  <small>{new Date(a.at).toLocaleDateString("fr-MA")}</small></p>
              ))}
              {(vp.data.audit || []).length === 0 && <p className="baron-desk-empty">ما كاين حتى نشاط مسجل</p>}
            </section>
          </div>
        </div>
        <aside className="baron-desk-side">
          <section className="baron-desk-card">
            <h2>Clercs &amp; Greffe <small>الكتبة والموظفون</small></h2>
            {members.map((m) => (
              <p key={m.id} className="baron-desk-member">
                <span className="baron-desk-avatar">{(m.name || "ب").trim().charAt(0)}</span>
                <span className="baron-desk-member-name">{m.name}
                  <small>{m.profession === "lawyer" ? "محامي" : "كاتب"} · {all.filter((c) => c.assignedToId === m.id).length} ملف</small></span>
                <em className="baron-desk-active">نشيط</em>
              </p>
            ))}
            {members.length === 0 && <p className="baron-desk-empty">ما كاين حتى عضو في الفريق</p>}
          </section>
          <section className="baron-desk-card">
            <h2>Alertes &amp; Échéances <small>تنبيهات وآجال</small></h2>
            {alerts.map((a, i) => (
              <button key={i} type="button" className="baron-desk-alert" onClick={() => vp.goTab(a.tab)}>
                <strong>{a.t}</strong><span>{a.b}</span>
              </button>
            ))}
            {alerts.length === 0 && <p className="baron-desk-empty">ما كاين حتى تنبيه</p>}
          </section>
        </aside>
      </div>
    </div>
  );
}

/* ---------- Today ---------- */
function TodayView({ vp }: { vp: VP }) {
  const { clientById, caseById } = maps(vp.data);
  const archivedIds = archivedCaseIds(vp.data);
  const liveTasks = visibleTasks(vp.data).filter(
    (t) => !(t.caseId && archivedIds.has(t.caseId)),
  );
  const overdue = liveTasks.filter((t) => !t.done && t.date < vp.today);
  const todaySessions = activeSessions(vp.data).filter((s) => s.date === vp.today);
  const todayTasks = liveTasks.filter((t) => t.date === vp.today);
  const missingDocs = vp.data.documents.filter(
    (d) => d.status === "missing" && !archivedIds.has(d.caseId),
  );
  const upcomingUpdates = activeCases(vp.data)
    .map((c) => ({ c, u: latestUpdate(c) }))
    .filter((x) => x.u?.nextSessionDate && x.u.nextSessionDate >= vp.today && x.u.nextSessionDate <= addDaysKey(vp.today, 7))
    .sort((a, b) => (a.u!.nextSessionDate).localeCompare(b.u!.nextSessionDate));
  const emptyAll = activeCases(vp.data).length === 0 && liveTasks.length === 0;

  const overdueDeadlines = [
    ...(vp.data.deadlines || []).filter((d) => !d.done && !d.handledAt && isPastDue(d.date, d.time)),
    ...activeCases(vp.data).filter((c) => c.deadlineDate && !c.deadlineHandledAt && isPastDue(c.deadlineDate, c.deadlineTime)),
    ...activeSessions(vp.data).filter((x) => !x.done && !x.handledAt && isPastDue(x.date, x.time)),
  ];
  const unreadNotifications = (vp.data.notifications || []).filter((n) => !n.readAt).length;
  const urgentCount =
    overdue.length + unreadNotifications +
    (vp.data.deadlines || []).filter((d) => !d.done && d.date <= addDaysKey(vp.today, 7)).length;
  const activeCount = activeCases(vp.data).length;
  const upcomingCount = activeSessions(vp.data).filter((x) => x.date >= vp.today && !x.done).length;
  const nextSession = activeSessions(vp.data)
    .filter((x) => x.date >= vp.today && !x.done)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time || "").localeCompare(b.time || ""))[0];
  const nextCase = nextSession ? caseById.get(nextSession.caseId) : undefined;
  const statCard =
    "baron-stat flex min-h-[6.85rem] flex-col items-center justify-center gap-1 rounded-[1.4rem] px-1.5 py-2 text-center";
  const serviceCard =
    "baron-service relative flex min-h-[6.85rem] flex-col items-center justify-start gap-1 rounded-[1.4rem] px-1.5 pb-8 pt-3 text-center";

  return (
    <div>
      <p className="baron-greeting text-center">
        السلام عليكم{vp.data.account ? `، ${vp.data.account.name}` : ""}
      </p>
      <h1 className="baron-headline mt-0.5 text-center">
        شنو عندك <span>اليوم؟</span>
      </h1>
      <p className="baron-date-pill mx-auto mt-2 flex w-fit items-center gap-2">
        <Icon d={I.calendar} size={20} />
        {fmtDay.format(parseKey(vp.today))}
      </p>
      <ViewModeNotice vp={vp} />
      {(overdueDeadlines.length > 0 || unreadNotifications > 0 ||
        (vp.data.deadlines || []).some((d) => !d.done && d.date <= addDaysKey(vp.today, 7))) && (
        <button type="button" onClick={() => vp.goTab("deadlines")}
          className="mt-4 flex min-h-16 w-full items-center gap-3 rounded-3xl border-2 border-[var(--danger)] bg-[var(--danger-bg)] px-5 py-3 text-start">
          <span className="shrink-0 text-[var(--danger)]"><Icon d={I.alert} size={28} /></span>
          <span className="flex-1 text-lg font-extrabold text-[var(--danger)]">
            {overdueDeadlines.length > 0
              ? `كاين ${overdueDeadlines.length} أجل فات وباقي بالأحمر حتى يتعامل معاه الأستاذ!`
              : unreadNotifications > 0
                ? `كاين ${unreadNotifications} تنبيه أجل جديد ما تقراش`
                : `كاين ${(vp.data.deadlines || []).filter((d) => !d.done && d.date <= addDaysKey(vp.today, 7)).length} أجل في السيمانة الجاية`}
          </span>
          <Icon d={I.chevL} size={22} />
        </button>
      )}

      <div className="mt-3 grid grid-cols-3 gap-2.5">
        <button type="button" onClick={() => vp.goTab("planning")} className={statCard}
          aria-label="جلسات اليوم، شوف التخطيط">
          <span className="baron-stat-icon"><Icon d={I.gavel} size={30} /></span>
          <span className="baron-stat-num">{todaySessions.length}</span>
          <span className="baron-stat-label">جلسات اليوم</span>
          <span className="baron-stat-sub">{upcomingCount} جلسة جاية</span>
        </button>
        <button type="button" onClick={() => vp.goTab("cases")} className={statCard}
          aria-label="الملفات النشيطة، شوف الملفات">
          <span className="baron-stat-icon baron-stat-icon-dark"><Icon d={I.folder} size={30} /></span>
          <span className="baron-stat-num">{activeCount}</span>
          <span className="baron-stat-label">ملفات نشيطة</span>
          <span className="baron-stat-sub">{missingDocs.length} وثيقة ناقصة</span>
        </button>
        <button type="button" onClick={() => vp.goTab("tasks")} className={statCard}
          aria-label="مهام مستعجلة، شوف المهام">
          <span className="baron-stat-icon baron-stat-icon-danger"><Icon d={I.alert} size={30} /></span>
          <span className="baron-stat-num">{urgentCount}</span>
          <span className="baron-stat-label">مهام مستعجلة</span>
          <span className="baron-stat-sub">تحتاج انتباهك</span>
        </button>
      </div>

      <div className="mt-4 flex items-center justify-between">
        <h2 className="baron-services-title">الخدمات</h2>
        <button type="button" onClick={() => vp.goTab("cases")}
          className="flex min-h-12 items-center gap-1 text-base font-bold text-[var(--brass)]">
          عرض الكل <Icon d={I.chevL} size={20} />
        </button>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2.5">
        <button type="button" onClick={() => vp.goTab("cases")} className={serviceCard}>
          <span className="baron-service-icon"><Icon d={I.users} size={32} /></span>
          <span className="baron-service-label">الملفات والموكّلين</span>
          <span className="baron-service-sub">{activeCount} ملف نشيط</span><span className="baron-service-chev"><Icon d={I.chevL} size={18} /></span>
        </button>
        <button type="button" onClick={() => vp.goTab("planning")} className={serviceCard}>
          <span className="baron-service-icon"><Icon d={I.calendar} size={32} /></span>
          <span className="baron-service-label">الجلسات والمواعيد</span>
          <span className="baron-service-sub">{upcomingCount} موعد قادم</span><span className="baron-service-chev"><Icon d={I.chevL} size={18} /></span>
        </button>
        <button type="button" onClick={() => vp.goTab("docs")} className={serviceCard}>
          <span className="baron-service-icon"><Icon d={I.file} size={32} /></span>
          <span className="baron-service-label">النماذج والوثائق</span>
          <span className="baron-service-sub">{TEMPLATES.length} نموذج جاهز</span><span className="baron-service-chev"><Icon d={I.chevL} size={18} /></span>
        </button>
      </div>

      {nextSession && nextCase && (
        <button type="button" onClick={() => vp.openCase(nextCase.id)}
          className="baron-next mt-3 flex w-full items-center gap-3 rounded-[1.4rem] px-3.5 py-3 text-start"
          aria-label="الجلسة الجاية، شوف التفاصيل">
          <span className="baron-next-date">
            <span className="block text-3xl font-extrabold leading-none">{parseKey(nextSession.date).getDate()}</span>
            <span className="block text-sm font-bold">{fmtMonth.format(parseKey(nextSession.date))}</span>
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[0.92rem] font-bold text-[var(--brass)]">
              الجلسة الجاية · {dayLabel(nextSession.date, vp.today)}
              {nextSession.time ? ` · ${nextSession.time}` : ""}
            </span>
            <span className="block truncate text-[1.05rem] font-extrabold text-white">
              {clientById.get(nextCase.clientId)?.name ?? ""} · {nextCase.subject}
            </span>
            <span className="block truncate text-base text-[var(--dim)]">
              {[nextCase.court, nextSession.courtroom ? `قاعة ${nextSession.courtroom}` : ""].filter(Boolean).join(" · ")}
            </span>
          </span>
          <span className="baron-next-gavel" aria-hidden="true"><Icon d={I.gavel} size={34} /></span>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <DeadlineBadge date={nextSession.date} time={nextSession.time} handledAt={nextSession.handledAt} />
              <span className="rounded-xl border border-[var(--gold-line)] px-3 py-1.5 text-base font-bold text-[var(--brass)]">التفاصيل <Icon d={I.chevL} size={16} /></span>
            </span>
        </button>
      )}

      {vp.arrange && (
        <button type="button" onClick={() => vp.setSheet({ kind: "case" })}
          className="baron-gold-cta mt-3">
          <span className="baron-gold-cta-plus"><Icon d={I.plus} size={26} /></span>
          <span className="flex-1 text-center">زيد ملف جديد</span>
          <span className="baron-gold-cta-chev" aria-hidden="true"><Icon d={I.chevL} size={22} /></span>
        </button>
      )}

      <button
        type="button"
        onClick={() => vp.goTab("docs")}
        className="dalil-gold-card mt-3 flex min-h-16 w-full items-center gap-3.5 ps-5 pe-4 py-3.5 text-start"
      >
        <span className="shrink-0 text-[var(--brass)]">
          <Icon d={I.file} size={30} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold text-[var(--text)]">الوثائق الإدارية والنماذج</span>
          <span className="block text-base text-[var(--dim)]">
            {TEMPLATES.length} نموذج واجد: المحكمة، التنفيذ، الأسرة، المقاطعة، العقود…
          </span>
        </span>
        <span className="shrink-0 text-[var(--dim)]"><Icon d={I.chevL} size={22} /></span>
      </button>

      <button
        type="button"
        onClick={openMahakimHome}
        className="dalil-gold-card mt-3 flex min-h-16 w-full items-center gap-3.5 ps-5 pe-4 py-3.5 text-start"
        aria-label="تتبع ملفات القضايا، في السيت الرسمي ديال المحكمة"
      >
        <span className="shrink-0 text-[var(--brass)]">
          <Icon d={I.scale} size={30} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold text-[var(--text)]">تتبع ملفات القضايا</span>
          <span className="block text-base text-[var(--dim)]">
            في السيت الرسمي ديال المحكمة
          </span>
        </span>
        <span className="shrink-0 text-[var(--dim)]"><Icon d={I.chevL} size={22} /></span>
      </button>

      <button
        type="button"
        onClick={() => vp.goTab("archive")}
        className="dalil-gold-card mt-3 flex min-h-16 w-full items-center gap-3.5 ps-5 pe-4 py-3.5 text-start"
        aria-label="أرشيف الموكّلين، قلب على وثيقة قديمة بالاسم ولا السنة ولا رقم الملف"
      >
        <span className="shrink-0 text-[var(--brass)]">
          <Icon d={I.archive} size={30} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold text-[var(--text)]">أرشيف الموكّلين</span>
          <span className="block text-base text-[var(--dim)]">
            الموكّل رجع بعد سنين؟ قلب بالاسم ولا السنة ولا رقم الملف وغادي تلقى وثائقو في ثواني
            {vp.data.files.length > 0 ? ` · ${vp.data.files.length} وثيقة في الأرشيف` : ""}
          </span>
        </span>
        <span className="shrink-0 text-[var(--dim)]"><Icon d={I.chevL} size={22} /></span>
      </button>

      {vp.arrange && (
        <button
          type="button"
          className={`${primaryBtn} mt-3 w-full`}
          onClick={() => vp.setSheet({ kind: "task", date: vp.today })}
        >
          <Icon d={I.checkSquare} /> زيد مهمة
        </button>
      )}

      {emptyAll && (
        <div className="mt-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 text-center">
          <p className="text-xl font-bold text-[var(--text)]">مازال ما كاين والو مرتب</p>
          <p className="mt-2 text-lg text-[var(--dim)]">
            {vp.arrange
              ? "بدا بزيادة أول ملف: الموكّل، القضية، المحكمة، وأول جلسة."
              : "المواعيد والملفات غادي يبانو هنا ملي يترتبو."}
          </p>
          <div className="mt-3 flex flex-col gap-3">
            {vp.arrange && (
              <button type="button" className={ghostBtn} onClick={() => vp.setSheet({ kind: "case" })}>
                <Icon d={I.plus} /> زيد أول ملف ليك
              </button>
            )}
          </div>
        </div>
      )}

      {overdue.length > 0 && (
        <>
          <SectionTitle>مهام فات وقتها</SectionTitle>
          <div className="flex flex-col gap-3">
            {overdue.map((t) => {
              const c = t.caseId ? caseById.get(t.caseId) : undefined;
              return (
                <div key={t.id}>
                  <p className="mb-1 text-base font-bold text-[var(--danger)]">{dayLabel(t.date, vp.today)}</p>
                  <TaskRow
                    task={t}
                    caseRow={c}
                    client={c ? clientById.get(c.clientId) : undefined}
                    overdue
                    arrange={vp.arrange}
                    onToggle={vp.toggleTask}
                    onEdit={(task) => vp.setSheet({ kind: "task", task })}
            data={vp.data}
                  />
                </div>
              );
            })}
          </div>
        </>
      )}

      {!emptyAll && (
        <>
          <SectionTitle>اليوم</SectionTitle>
          <AgendaDay vp={vp} date={vp.today} emptyText="اليوم ما عندك حتى جلسة ولا مهمة. نهار خفيف!" />

          <SectionTitle>غدا · {fmtDayShort.format(parseKey(addDaysKey(vp.today, 1)))}</SectionTitle>
          <AgendaDay vp={vp} date={addDaysKey(vp.today, 1)} emptyText="غدا ما كاين والو مرتب حتى دابا." />

          <SectionTitle>بعد غدا · {fmtDayShort.format(parseKey(addDaysKey(vp.today, 2)))}</SectionTitle>
          <AgendaDay vp={vp} date={addDaysKey(vp.today, 2)} emptyText="بعد غدا ما كاين والو مرتب حتى دابا." />

          {upcomingUpdates.length > 0 && (
            <>
              <SectionTitle>جلسات جاية من جديد الملفات</SectionTitle>
              <div className="flex flex-col gap-3">
                {upcomingUpdates.map(({ c, u }) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => vp.openCase(c.id)}
                    className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-start"
                  >
                    <span className="block text-lg font-bold text-[var(--text)]">
                      {clientById.get(c.clientId)?.name ?? ""} · {c.subject}
                    </span>
                    <span className="block text-base text-[var(--dim)]">
                      الجلسة الجاية: {dayLabel(u!.nextSessionDate, vp.today)} · {fmtDayShort.format(parseKey(u!.nextSessionDate))}
                      {u!.action ? ` — آخر إجراء: ${u!.action}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}

          {missingDocs.length > 0 && (
            <>
              <SectionTitle>وثائق ناقصة خاصها تجي</SectionTitle>
              <div className="flex flex-col gap-3">
                {missingDocs.slice(0, 8).map((d) => {
                  const c = caseById.get(d.caseId);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => c && vp.openCase(c.id)}
                      className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-start"
                    >
                      <span className="text-[var(--danger)]">
                        <Icon d={I.file} size={26} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-lg font-bold text-[var(--text)]">{d.name}</span>
                        <span className="block text-base text-[var(--dim)]">
                          {c ? `${clientById.get(c.clientId)?.name ?? ""} · ${c.subject}` : ""}
                        </span>
                      </span>
                      <Badge tone="danger">ناقصة</Badge>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- Planning (month calendar) ---------- */
function PlanningView({ vp }: { vp: VP }) {
  const todayDate = parseKey(vp.today);
  const [cursor, setCursor] = useState({ y: todayDate.getFullYear(), m: todayDate.getMonth() });
  const [selected, setSelected] = useState(vp.today);

  const first = new Date(cursor.y, cursor.m, 1);
  const offset = (first.getDay() + 6) % 7; // Monday-first
  const daysInMonth = new Date(cursor.y, cursor.m + 1, 0).getDate();
  const cells = Math.ceil((offset + daysInMonth) / 7) * 7;

  const sessionsByDate = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of activeSessions(vp.data)) m.set(s.date, (m.get(s.date) ?? 0) + 1);
    return m;
  }, [vp.data]);
  const tasksByDate = useMemo(() => {
    const m = new Map<string, { open: number; overdue: boolean }>();
    const archivedIds = archivedCaseIds(vp.data);
    for (const t of visibleTasks(vp.data)) {
      if (t.caseId && archivedIds.has(t.caseId)) continue;
      const cur = m.get(t.date) ?? { open: 0, overdue: false };
      if (!t.done) {
        cur.open += 1;
        if (t.date < vp.today) cur.overdue = true;
      }
      m.set(t.date, cur);
    }
    return m;
  }, [vp.data.tasks, vp.today]);

  const moveMonth = (n: number) => {
    const d = new Date(cursor.y, cursor.m + n, 1);
    setCursor({ y: d.getFullYear(), m: d.getMonth() });
  };
  const jumpTo = (key: string) => {
    setSelected(key);
    const d = parseKey(key);
    setCursor({ y: d.getFullYear(), m: d.getMonth() });
  };

  const upcoming: string[] = [];
  for (let i = 0; i < 21; i++) {
    const key = addDaysKey(vp.today, i);
    if ((sessionsByDate.get(key) ?? 0) > 0 || (tasksByDate.get(key)?.open ?? 0) > 0) {
      upcoming.push(key);
    }
  }

  return (
    <div>
      <h1 className="text-3xl font-bold text-[var(--text)]">التخطيط</h1>
      <ViewModeNotice vp={vp} />

      <div className="mt-4 flex gap-2">
        {[
          ["اليوم", vp.today],
          ["غدا", addDaysKey(vp.today, 1)],
          ["بعد غدا", addDaysKey(vp.today, 2)],
        ].map(([label, key]) => (
          <button
            key={key}
            type="button"
            onClick={() => jumpTo(key ?? vp.today)}
            className={`min-h-14 flex-1 rounded-2xl text-lg font-bold ${
              selected === key
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          className="flex min-h-14 flex-1 items-center justify-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-lg font-bold text-[var(--text)]"
          onClick={async () => {
            try {
              await reviewedPrintHtml(
                `جلسات-${cursor.y}-${pad(cursor.m + 1)}.html`,
                monthSessionsHtml(vp.data, cursor.y, cursor.m),
              );
            } catch { /* المستخدم لغى المشاركة */ }
          }}
        >
          <Icon d={I.printer} size={22} /> جلسات الشهر PDF
        </button>
        <button
          type="button"
          className="flex min-h-14 flex-1 items-center justify-center gap-2 rounded-2xl bg-[#1faa55] text-lg font-bold text-white"
          onClick={() => {
            const text = monthSessionsText(vp.data, cursor.y, cursor.m);
            void reviewedExportText("جلسات الشهر — واتساب", text, () => {
              window.location.href = `https://wa.me/?text=${encodeURIComponent(text)}`;
            });
          }}
        >
          صيفط في واتساب
        </button>
      </div>
      <p className="mt-2 text-base text-[var(--dim)]">
        «جلسات الشهر PDF» كيصايب ورقة بجلسات الشهر المعروض: افتحها واطبعها ولا حفظها PDF، وواتساب كيصيفط نفس الجلسات كنص.
      </p>
      <button type="button"
        className="mt-3 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] text-lg font-bold text-[var(--on-accent)]"
        onClick={async () => {
          const tomorrow = addDaysKey(vp.today, 1);
          const list = activeSessions(vp.data).filter((x) => x.date === tomorrow);
          const rows = list.map((x) => {
            const c = vp.data.cases.find((y) => y.id === x.caseId);
            const cl = c ? vp.data.clients.find((y) => y.id === c.clientId)?.name ?? "" : "";
            return `<tr><td>${escHtml(x.time || "—")}</td><td>${escHtml(cl)}</td><td>${escHtml(c?.subject ?? "")}</td><td>${escHtml(c?.court ?? "")}</td><td>${escHtml(x.courtroom || "—")}</td><td dir="ltr">${escHtml(c ? fullCaseNumber(c) : "")}</td></tr>`;
          }).join("");
          const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>جلسات غدا</title>`
            + `<style>@page{size:A4;margin:12mm}body{font-family:sans-serif;color:#1b3a5c}h1{text-align:center}`
            + `table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:8px;text-align:right}th{background:#1b3a5c;color:#fff}</style></head>`
            + `<body><h1>جلسات غدا — ${escHtml(fmtDay.format(parseKey(tomorrow)))}</h1>`
            + (list.length ? `<table><thead><tr><th>الساعة</th><th>الموكّل</th><th>القضية</th><th>المحكمة</th><th>القاعة</th><th>رقم الملف</th></tr></thead><tbody>${rows}</tbody></table>`
              : `<p style="text-align:center">ما كاينة حتى جلسة غدا.</p>`)
            + `<script>window.onload=function(){window.print()}<\/script></body></html>`;
          try { await reviewedPrintHtml(`جلسات-غدا-${tomorrow}.html`, html); } catch { /* */ }
        }}>
        <Icon d={I.printer} size={22} /> ورقة «جلسات غدا» للطباعة
      </button>

      <div className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex items-center justify-between px-1 pb-2">
          <button
            type="button"
            aria-label="الشهر اللي قبل"
            onClick={() => moveMonth(-1)}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--text)]"
          >
            <Icon d={I.chevR} />
          </button>
          <p className="text-xl font-bold text-[var(--text)]">{fmtMonth.format(first)}</p>
          <button
            type="button"
            aria-label="الشهر الجاي"
            onClick={() => moveMonth(1)}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--text)]"
          >
            <Icon d={I.chevL} />
          </button>
        </div>
        <div className="grid grid-cols-7 text-center">
          {WEEKDAYS.map((w) => (
            <p key={w} className="py-1 text-sm font-bold text-[var(--dim)]">
              {w}
            </p>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: cells }, (_, i) => {
            const dayNum = i - offset + 1;
            if (dayNum < 1 || dayNum > daysInMonth) return <span key={i} />;
            const key = toKey(new Date(cursor.y, cursor.m, dayNum));
            const sCount = sessionsByDate.get(key) ?? 0;
            const tInfo = tasksByDate.get(key);
            const isToday = key === vp.today;
            const isSel = key === selected;
            return (
              <button
                key={key}
                type="button"
                aria-label={`${fmtDay.format(parseKey(key))}${sCount ? `، ${sCount} جلسات` : ""}${tInfo?.open ? `، ${tInfo.open} مهام` : ""}`}
                aria-pressed={isSel}
                onClick={() => setSelected(key)}
                className={`flex min-h-14 flex-col items-center justify-center rounded-xl py-1 ${
                  isSel
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : isToday
                      ? "bg-[var(--brass-bg)] text-[var(--text)] ring-2 ring-[var(--brass)]"
                      : "text-[var(--text)]"
                }`}
              >
                <span className={`text-lg leading-6 ${isToday || isSel ? "font-bold" : "font-semibold"}`}>
                  {dayNum}
                </span>
                <span className="flex h-3 items-center gap-1">
                  {sCount > 0 && (
                    <span className={`h-2.5 w-2.5 rounded-full ${isSel ? "bg-[var(--on-accent)]" : "bg-[var(--accent)]"}`} />
                  )}
                  {(tInfo?.open ?? 0) > 0 && (
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        tInfo?.overdue ? "bg-[var(--danger)]" : isSel ? "bg-[var(--on-accent)]" : "bg-[var(--brass)]"
                      }`}
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 px-2 pt-3 text-base text-[var(--dim)]">
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" /> جلسة في المحكمة
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--brass)]" /> مهمة
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--danger)]" /> فات وقتها
          </span>
        </div>
      </div>

      <SectionTitle
        action={
          vp.arrange ? (
            <AddButton label="مهمة" onClick={() => vp.setSheet({ kind: "task", date: selected })} />
          ) : undefined
        }
      >
        {dayLabel(selected, vp.today)} · {fmtDay.format(parseKey(selected))}
      </SectionTitle>
      <AgendaDay vp={vp} date={selected} emptyText="هاد النهار ما فيه حتى جلسة ولا مهمة." />

      <SectionTitle>فهرس المواعيد الجاية</SectionTitle>
      {upcoming.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
          ما كاين حتى موعد مرتب في 3 سيمانات الجاية.
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          {upcoming.map((key) => (
            <div key={key}>
              <button
                type="button"
                onClick={() => jumpTo(key)}
                className="mb-2 text-lg font-bold text-[var(--brass)]"
              >
                {dayLabel(key, vp.today)} · {fmtDay.format(parseKey(key))}
              </button>
              <AgendaDay vp={vp} date={key} emptyText="" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- Cases ---------- */
function nextSession(data: Data, caseId: number, today: string): Session | undefined {
  return data.sessions
    .filter((s) => s.caseId === caseId && !s.done && s.date >= today)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))[0];
}

/** زر «انتهاء الملف» بضغطة وحدة: الملف يمشي للأرشيف (ملفات منتهية)
    بلا حذف، ويرجع للنشيطة بضغطة أخرى من نفس الزر. */
function ArchiveCaseButton({ vp, caseRow, wide = false }: { vp: VP; caseRow: CaseRow; wide?: boolean }) {
  const invalidate = useInvalidate();
  const toggle = useMutation({
    mutationFn: () =>
      api.setCaseArchived({ token: vp.token, id: caseRow.id, archived: !caseRow.archived }),
    onSuccess: invalidate,
    onError: () => {},
  });
  if (!vp.arrange) return null;
  const label = caseRow.archived ? "رجعو للنشيطة" : "انتهاء الملف";
  return (
    <button
      type="button"
      disabled={toggle.isPending}
      onClick={() => toggle.mutate()}
      aria-label={`${label}: ${caseRow.subject}`}
      title={caseRow.archived ? "رجع هاد الملف للملفات النشيطة" : "سالينا مع هاد الملف؟ صيفطو للأرشيف بلا حذف"}
      className={
        wide
          ? "flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full border-2 border-[var(--gold-line)] bg-[var(--surface)] px-4 text-base font-bold text-[var(--text)] disabled:opacity-50"
          : "flex w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] px-1 py-2 text-sm font-bold text-[var(--dim)] disabled:opacity-50"
      }
    >
      <Icon d={caseRow.archived ? I.back : I.archive} size={wide ? 20 : 24} />
      {label}
    </button>
  );
}

function CaseCard({ vp, caseRow }: { vp: VP; caseRow: CaseRow }) {
  const { clientById } = maps(vp.data);
  const client = clientById.get(caseRow.clientId);
  const next = nextSession(vp.data, caseRow.id, vp.today);
  const missing = vp.data.documents.filter((d) => d.caseId === caseRow.id && d.status === "missing").length;
  return (
    <div className="flex items-stretch gap-2">
    <button
      type="button"
      onClick={() => vp.openCase(caseRow.id)}
      className="min-w-0 flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-start"
    >
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block truncate text-xl font-bold text-[var(--text)]">{client?.name ?? "—"}</span>
          <span className="block truncate text-lg text-[var(--dim)]">
            {caseRow.subject} · {caseRow.caseType}
          </span>
        </span>
        <Badge tone={caseRow.status === "open" ? "brass" : caseRow.status === "judged" ? "ok" : "dim"}>
          {STATUS_LABEL[caseRow.status]}
        </Badge>
      </span>
      <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-base text-[var(--dim)]">
        {caseRow.court && (
          <span className="inline-flex items-center gap-1">
            <Icon d={I.pin} size={16} /> {caseRow.court}
          </span>
        )}
        {caseRow.caseNumber && <span>رقم الملف: {caseRow.caseNumber}</span>}
        {caseRow.opponent && <span>ضد: {caseRow.opponent}</span>}
      </span>
      <span className="mt-3 flex flex-wrap gap-2">
        {next && !caseRow.archived ? (
          <Badge tone="brass">
            الجلسة الجاية: {dayLabel(next.date, vp.today)}
            {next.time ? ` · ${next.time}` : ""}
          </Badge>
        ) : (
          caseRow.status === "open" && !caseRow.archived && <Badge tone="dim">ما كاينة حتى جلسة مرتبة</Badge>
        )}
        {next && !caseRow.archived && (
          <DeadlineBadge date={next.date} time={next.time} handledAt={next.handledAt} prefix="الجلسة" />
        )}
        {caseRow.deadlineDate && !caseRow.archived && (
          <DeadlineBadge date={caseRow.deadlineDate} time={caseRow.deadlineTime}
            handledAt={caseRow.deadlineHandledAt} prefix="أجل الملف" />
        )}
        {!caseRow.deadlineDate && caseRow.status === "open" && !caseRow.archived && (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--danger)] bg-[var(--danger-bg)] px-3 py-1 text-sm font-extrabold text-[var(--danger)]">
            ما كاينش أجل واضح للملف
          </span>
        )}
        {(vp.data.deadlines || []).filter((d) => d.caseId === caseRow.id && !d.done && !d.handledAt)
          .sort((a, b) => dueMsOf(a.date, a.time) - dueMsOf(b.date, b.time)).slice(0, 1)
          .map((d) => (
            <DeadlineBadge key={d.id} date={d.date} time={d.time} prefix={`أجل ${d.kind}`} />
          ))}
        {missing > 0 && <Badge tone="danger">{missing} وثائق ناقصة</Badge>}
        {latestUpdate(caseRow) && (
          <Badge tone="dim">آخر إجراء: {latestUpdate(caseRow)!.action}</Badge>
        )}
        {caseRow.archived && <Badge tone="dim">ملف منتهي — في الأرشيف</Badge>}
        {caseRow.assignedToId && (
          <Badge tone="brass">
            مسند لـ{memberName(vp.data, caseRow.assignedToId) || "عضو في الفريق"}
          </Badge>
        )}
      </span>
    </button>
    <ArchiveCaseButton vp={vp} caseRow={caseRow} />
    </div>
  );
}

function CasesView({ vp }: { vp: VP }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | CaseRow["status"]>("all");
  /* كل نوع ديال المحاكم بوحدو: الابتدائية، الاستئنافية، التجارية… */
  const [courtFilter, setCourtFilter] = useState<"all" | CourtKind>("all");
  /* «انتهاء الملف»: النشيطة بوحدها، والمنتهية في قسمها بوحدها
     (ماشي «أرشيف الموكّلين» ديال الوثائق المصورة). */
  const [showFinished, setShowFinished] = useState(false);
  const baseCases = showFinished ? archivedCases(vp.data) : activeCases(vp.data);
  const { clientById } = maps(vp.data);
  const courtCounts = new Map<CourtKind, number>();
  for (const c of baseCases) {
    const kind = courtKind(c.court);
    if (kind) courtCounts.set(kind, (courtCounts.get(kind) ?? 0) + 1);
  }
  const list = baseCases
    .filter((c) => filter === "all" || c.status === filter)
    .filter((c) => courtFilter === "all" || courtKind(c.court) === courtFilter)
    .filter((c) => {
      const hay = `${clientById.get(c.clientId)?.name ?? ""} ${c.subject} ${c.court} ${c.caseNumber} ${c.opponent}`;
      return hay.includes(q.trim());
    })
    .sort((a, b) => {
      const na = nextSession(vp.data, a.id, vp.today)?.date ?? "9999";
      const nb = nextSession(vp.data, b.id, vp.today)?.date ?? "9999";
      return na.localeCompare(nb);
    });
  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold text-[var(--text)]">الملفات</h1>
        {vp.arrange && <AddButton label="ملف جديد" onClick={() => vp.setSheet({ kind: "case" })} />}
      </div>
      <ViewModeNotice vp={vp} />
      <div className="mt-4 flex gap-2" role="group" aria-label="الملفات النشيطة ولا المنتهية">
        {([
          [false, `الملفات النشيطة (${activeCases(vp.data).length})`],
          [true, `ملفات منتهية (${archivedCases(vp.data).length})`],
        ] as const).map(([key, label]) => (
          <button
            key={String(key)}
            type="button"
            aria-pressed={showFinished === key}
            onClick={() => setShowFinished(key)}
            className={`flex min-h-14 flex-1 items-center justify-center gap-2 rounded-2xl text-lg font-bold ${
              showFinished === key
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            <Icon d={key ? I.archive : I.folder} size={22} /> {label}
          </button>
        ))}
      </div>
      {showFinished && (
        <p className="mt-2 text-base text-[var(--dim)]">
          هادو الملفات اللي سالينا معاهم بـ«انتهاء الملف»: ما كيبانوش في النشيطة ولا الجلسات ولا التنبيهات، وبياناتهم ووثائقهم باقيين كاملين. رجع أي ملف للنشيطة بضغطة على «رجعو للنشيطة».
        </p>
      )}
      <div className="relative mt-4">
        <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[var(--dim)]">
          <Icon d={I.search} size={22} />
        </span>
        <input
          aria-label="قلب في الملفات"
          className={`${inputCls} pr-12`}
          placeholder="قلب بالاسم، المحكمة، رقم الملف…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="mt-3 flex gap-2">
        {(
          [
            ["all", "الكل"],
            ["open", "جاري"],
            ["judged", "محفوظ/محكوم"],
            ["closed", "مسدودة"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`min-h-12 flex-1 rounded-2xl text-base font-bold ${
              filter === key
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <Field label="المحكمة">
        <select aria-label="نوع المحكمة" className={inputCls} value={courtFilter} onChange={(e) => setCourtFilter(e.target.value as "all" | CourtKind)}>
          <option value="all">كل المحاكم ({baseCases.length})</option>
          {COURT_GROUPS.map((group) => (
            <option key={group.key} value={group.key}>{group.label} ({courtCounts.get(group.key) ?? 0})</option>
          ))}
        </select>
      </Field>
      <div className="mt-4 flex flex-col gap-3">
        {list.map((c) => (
          <CaseCard key={c.id} vp={vp} caseRow={c} />
        ))}
        {list.length === 0 && (
          <div className="rounded-2xl bg-[var(--surface-alt)] px-4 py-6 text-center text-lg text-[var(--dim)]">
            <p>{baseCases.length === 0 ? (showFinished ? "ما كاين حتى ملف منتهي حتى دابا." : "مازال ما كاين حتى ملف نشيط.") : courtFilter !== "all" && !q.trim() ? "ما كاين حتى ملف في هاد النوع ديال المحاكم." : "ما لقينا حتى ملف بهاد القلب."}</p>
            {vp.data.cases.length === 0 && vp.arrange && (
              <button type="button" className={`${primaryBtn} mx-auto mt-4`} onClick={() => vp.setSheet({ kind: "case" })}>
                <Icon d={I.plus} /> زيد أول ملف ليك
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- Clients ---------- */
function waLink(phone: string): string {
  // في الديمو الرقم مثال: كنفتحو واتساب بلا رقم والمستخدم يختار بنفسو،
  // باش ما يوصل حتى ميساج لشخص حقيقي برقم وهمي.
  if (demoActive()) return "https://wa.me/";
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("0")) digits = `212${digits.slice(1)}`;
  return `https://wa.me/${digits}`;
}
function telLink(phone: string): string {
  return demoActive() ? "tel:0000000000" : `tel:${phone.replace(/\s/g, "")}`;
}

function ClientsView({ vp }: { vp: VP }) {
  const [q, setQ] = useState("");
  const searched = vp.data.clients.filter(
    (c) => c.name.includes(q.trim()) || c.phone.includes(q.trim()),
  );
  /* الموكّل يبقى ظاهر بملفاتو النشيطة؛ إلا سالات ملفاتو كاملين
     بـ«انتهاء الملف» كيمشي لقسم «موكّلين ملفاتهم منتهية» لتحت. */
  const list = searched.filter((c) => !clientFinished(vp.data, c.id));
  const finishedList = searched.filter((c) => clientFinished(vp.data, c.id));
  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold text-[var(--text)]">الموكّلين</h1>
        {vp.arrange && <AddButton label="موكّل جديد" onClick={() => vp.setSheet({ kind: "client" })} />}
      </div>
      <ViewModeNotice vp={vp} />
      <div className="relative mt-4">
        <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[var(--dim)]">
          <Icon d={I.search} size={22} />
        </span>
        <input
          aria-label="قلب في الموكّلين"
          className={`${inputCls} pr-12`}
          placeholder="قلب بالاسم ولا الهاتف…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="mt-4 flex flex-col gap-3">
        {list.map((c) => {
          const count = vp.data.cases.filter((x) => x.clientId === c.id && !x.archived).length;
          const finishedCount = vp.data.cases.filter((x) => x.clientId === c.id && x.archived).length;
          const fileCount = vp.data.files.filter((f) => f.clientId === c.id).length;
          return (
            <div
              key={c.id}
              className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <button
                type="button"
                onClick={() => vp.openClient(c.id)}
                className="min-w-0 flex-1 text-start"
                aria-label={`شوف الموكّل ${c.name}`}
              >
                <span className="block truncate text-xl font-bold text-[var(--text)]">{c.name}</span>
                <span className="block text-base text-[var(--dim)]">
                  {count} {count === 1 ? "ملف نشيط" : "ملفات نشيطة"}
                  {finishedCount > 0 ? ` · ${finishedCount} منتهي` : ""}
                  {fileCount > 0 ? ` · ${fileCount} وثائق مصورة` : ""}
                  {c.phone ? ` · ${c.phone}` : ""}
                </span>
              </button>
              {c.phone && (
                <a
                  href={telLink(c.phone)}
                  aria-label={`عيط لـ ${c.name}`}
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[var(--ok-bg)] text-[var(--ok)]"
                >
                  <Icon d={I.phone} size={26} />
                </a>
              )}
            </div>
          );
        })}
        {list.length === 0 && finishedList.length === 0 && (
          <div className="rounded-2xl bg-[var(--surface-alt)] px-4 py-6 text-center text-lg text-[var(--dim)]">
            <p>
              {vp.data.clients.length === 0
                ? vp.arrange
                  ? "مازال ما كاين حتى موكّل."
                  : "مازال ما كاين حتى موكّل مرتب."
                : "ما لقينا حتى موكّل بهاد القلب."}
            </p>
            {vp.data.clients.length === 0 && vp.arrange && (
              <button
                type="button"
                className={`${primaryBtn} mx-auto mt-4 min-h-14 px-6 text-lg`}
                onClick={() => vp.setSheet({ kind: "client" })}
              >
                <Icon d={I.plus} size={22} /> موكّل جديد
              </button>
            )}
          </div>
        )}
      </div>
      {finishedList.length > 0 && (
        <>
          <SectionTitle>موكّلين ملفاتهم منتهية</SectionTitle>
          <p className="-mt-2 mb-3 text-base text-[var(--dim)]">
            سالينا مع ملفاتهم كاملين بـ«انتهاء الملف»، فما بقاوش معمرين القائمة النشيطة. بياناتهم ووثائقهم باقيين، وافتح أي واحد باش ترجع ملفو للنشيطة إلا رجع.
          </p>
          <div className="flex flex-col gap-3">
            {finishedList.map((c) => {
              const count = vp.data.cases.filter((x) => x.clientId === c.id && x.archived).length;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => vp.openClient(c.id)}
                  aria-label={`شوف الموكّل ${c.name}، ملفاتو منتهية`}
                  className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] p-4 text-start opacity-80"
                >
                  <span className="shrink-0 text-[var(--dim)]"><Icon d={I.archive} size={26} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xl font-bold text-[var(--text)]">{c.name}</span>
                    <span className="block text-base text-[var(--dim)]">
                      {count} {count === 1 ? "ملف منتهي" : "ملفات منتهية"}
                      {c.phone ? ` · ${c.phone}` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 text-[var(--dim)]"><Icon d={I.chevL} size={22} /></span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- Tasks ---------- */
function TasksView({ vp }: { vp: VP }) {
  const { clientById, caseById } = maps(vp.data);
  const archivedIds = archivedCaseIds(vp.data);
  const myTasks = visibleTasks(vp.data).filter(
    (t) => !(t.caseId && archivedIds.has(t.caseId)),
  );
  const groups: { title: string; tasks: Task[] }[] = [
    { title: "فات وقتها", tasks: myTasks.filter((t) => !t.done && t.date < vp.today) },
    { title: "اليوم", tasks: myTasks.filter((t) => !t.done && t.date === vp.today) },
    { title: "غدا", tasks: myTasks.filter((t) => !t.done && t.date === addDaysKey(vp.today, 1)) },
    {
      title: "من بعد",
      tasks: myTasks.filter((t) => !t.done && t.date > addDaysKey(vp.today, 1)),
    },
    { title: "ساليتيهم", tasks: myTasks.filter((t) => t.done).slice(-20).reverse() },
  ];
  return (
    <div>
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold text-[var(--text)]">المهام</h1>
        {vp.arrange && <AddButton label="مهمة جديدة" onClick={() => vp.setSheet({ kind: "task" })} />}
      </div>
      <ViewModeNotice vp={vp} />
      {myTasks.length === 0 && (
        <p className="mt-6 rounded-2xl bg-[var(--surface-alt)] px-4 py-6 text-center text-lg text-[var(--dim)]">
          {vp.arrange
            ? "مازال ما كاينة حتى مهمة. برك على «مهمة جديدة» وعمر شنو خاصك تدير، إمتى، وفين."
            : "مازال ما كاينة حتى مهمة مرتبة."}
        </p>
      )}
      {groups.map(
        (g) =>
          g.tasks.length > 0 && (
            <div key={g.title}>
              <SectionTitle>{g.title}</SectionTitle>
              <div className="flex flex-col gap-3">
                {g.tasks.map((t) => {
                  const c = t.caseId ? caseById.get(t.caseId) : undefined;
                  return (
                    <div key={t.id}>
                      {g.title !== "اليوم" && g.title !== "غدا" && (
                        <p className="mb-1 text-base font-bold text-[var(--dim)]">
                          {dayLabel(t.date, vp.today)} · {fmtDayShort.format(parseKey(t.date))}
                        </p>
                      )}
                      <TaskRow
                        task={t}
                        caseRow={c}
                        client={c ? clientById.get(c.clientId) : undefined}
                        overdue={t.date < vp.today}
                        arrange={vp.arrange}
                        onToggle={vp.toggleTask}
                        onEdit={(task) => vp.setSheet({ kind: "task", task })}
            data={vp.data}
                      />
                      {(
                        <button
                          type="button"
                          aria-label={`حيد المهمة: ${t.title}`}
                          onClick={() =>
                            vp.confirmDelete(`تحيد المهمة «${t.title}»؟`, (reason) =>
                              api.deleteTask({ id: t.id, token: vp.token, reason }), true)
                          }
                          className="mt-1 flex min-h-11 items-center gap-1 px-2 text-base font-semibold text-[var(--danger)]"
                        >
                          <Icon d={I.trash} size={18} /> حيد المهمة
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ),
      )}
    </div>
  );
}


/* ---------- جديد الملف + رابط الموكّل ---------- */
function CaseUpdatesAndShare({ vp, caseRow, client }: { vp: VP; caseRow: CaseRow; client?: Client }) {
  const invalidate = useInvalidate();
  const [action, setAction] = useState("");
  const [nextDate, setNextDate] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState("");
  const [proposal, setProposal] = useState<{ rawText: string; extracted: boolean } | null>(null);
  const inApp = dalilBridge() !== null;

  /* الابليكاسيو كترجع بنص نتيجة محاكم: كنستخرجو اقتراح ونعمرو الخانات،
     والكاتب كيراجع ويعدل ويوافق بيدو — ما كيتسجل والو بوحدو. */
  useEffect(() => {
    const w = window as unknown as {
      __dalilMahakimResult?: (caseId: number, rawText: string) => void;
    };
    const prev = w.__dalilMahakimResult;
    w.__dalilMahakimResult = (caseId: number, rawText: string) => {
      if (caseId !== caseRow.id) return;
      const p = parseMahakimText(rawText ?? "");
      if (p.action) setAction(p.action);
      if (p.nextSessionDate) setNextDate(p.nextSessionDate);
      setProposal({ rawText: p.rawText, extracted: Boolean(p.action || p.nextSessionDate) });
      setErr("");
    };
    return () => { w.__dalilMahakimResult = prev; };
  }, [caseRow.id]);

  const updates = [...(caseRow.updates ?? [])].sort((a, b) => b.createdAt - a.createdAt);
  const latest = updates[0];

  const add = useMutation({
    mutationFn: () =>
      api.addCaseUpdate({ token: vp.token, caseId: caseRow.id, action: action.trim(), nextSessionDate: nextDate, note: note.trim() }),
    onSuccess: () => { invalidate(); setAction(""); setNextDate(""); setNote(""); setErr(""); setProposal(null); },
    onError: (e) => setErr(e.message),
  });
  const share = useMutation({
    mutationFn: (mode: "create" | "revoke") => api.setCaseShare({ token: vp.token, caseId: caseRow.id, mode }),
    onSuccess: () => { invalidate(); setCopied(""); },
    onError: (e) => setErr(e.message),
  });

  const copyText = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(label); }
    catch { setCopied(""); setErr("ما قدرناش ننسخو، نسخ بيدك: " + text); }
  };
  const waText = caseRow.shareToken
    ? `السلام ${client?.name ?? ""}، هادا رابط خاص بملفك «${caseRow.subject}»${fullCaseNumber(caseRow) ? ` رقم ${fullCaseNumber(caseRow)}` : ""} باش تشوف فين وصل في أي وقت: ${clientShareUrl(caseRow)}${latest ? `\nآخر جديد: ${latest.action}${latest.nextSessionDate ? `\nالجلسة الجاية: ${latest.nextSessionDate}` : ""}` : ""}`
    : "";

  return (
    <>
      <SectionTitle>جديد الملف</SectionTitle>
      <div className="flex flex-col gap-3">
        <button
          type="button"
          className={primaryBtn}
          onClick={() => {
            requestAppUpdateIfOld();
            const bridge = dalilBridge();
            try {
              if (!bridge) throw new Error("no bridge");
              bridge.fetchMahakim(
                caseRow.id,
                caseRow.caseSeq ?? "",
                caseRow.caseCode ?? "",
                caseRow.caseYear ?? "",
                fullCaseNumber(caseRow),
              );
            } catch {
              void openMahakim(caseRow);
            }
          }}
        >
          <Icon d={I.scale} /> تتبع ملفات القضايا
          {fullCaseNumber(caseRow) ? <span dir="ltr">({fullCaseNumber(caseRow)})</span> : null}
        </button>
        <p className="-mt-1 text-base text-[var(--dim)]">
          {inApp
            ? "كتتحل صفحة تتبع ملفات القضايا داخل الابليكاسيو والرقم معمّر: اختار المحكمة ودخل رمز التحقق إلا بان، والنتيجة كترجع هنا كاقتراح تراجعو قبل ما يتسجل."
            : "الرقم الكامل كيتنسخ بوحدو: لصقو في خانات تتبع ملفات القضايا في السيت الرسمي ديال المحكمة، واختار المحكمة."}
        </p>
        {proposal && (
          <div className="rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-4" role="status">
            <p className="text-lg font-bold text-[var(--text)]">
              {proposal.extracted
                ? "وصلات نتيجة تتبع ملفات القضايا: راجع الخانات لتحت، عدّل إلا خاص، وضغط «زيد الجديد» باش تتسجل."
                : "وصلات صفحة محاكم ولكن ما قدرناش نستخرجو منها الجديد: شوف النص لتحت ودخل آخر إجراء بيدك."}
            </p>
            <details className="mt-2">
              <summary className="cursor-pointer text-base font-semibold text-[var(--dim)]">
                النص اللي تقرا من محاكم
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl bg-[var(--surface-alt)] p-3 text-sm text-[var(--text)]">
                {proposal.rawText || "(خاوي)"}
              </pre>
            </details>
            <button
              type="button"
              className={`${ghostBtn} mt-3`}
              onClick={() => setProposal(null)}
            >
              صافي، فهمت
            </button>
          </div>
        )}
        {vp.arrange && (
          <form
            className="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (!action.trim()) return setErr("كتب آخر إجراء وصل ليه الملف");
              add.mutate();
            }}
          >
            <Field label="آخر إجراء *">
              <input aria-label="آخر إجراء" className={inputCls} value={action} onChange={(e) => setAction(e.target.value)} placeholder="مثال: تأجلت لاستكمال الوثائق" />
            </Field>
            <Field label="تاريخ الجلسة الجاية">
              <input aria-label="تاريخ الجلسة الجاية" type="date" className={inputCls} value={nextDate} onChange={(e) => setNextDate(e.target.value)} />
            </Field>
            <Field label="ملاحظة للموكّل (اختياري)">
              <textarea aria-label="ملاحظة للموكّل" className={inputCls} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: جيب معاك بطاقة التعريف" />
            </Field>
            <FormError msg={err} />
            <button type="submit" className={primaryBtn} disabled={add.isPending}>زيد الجديد</button>
          </form>
        )}
        {updates.length === 0 ? (
          <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
            مازال ما تسجل حتى جديد لهاد الملف.
          </p>
        ) : (
          updates.map((u) => (
            <div key={u.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <p className="text-lg font-bold text-[var(--text)]">{u.action}</p>
              <p className="mt-1 text-base text-[var(--dim)]">
                تسجل نهار {new Intl.DateTimeFormat("ar-MA-u-nu-latn", { day: "numeric", month: "numeric", year: "numeric" }).format(new Date(u.createdAt))}
                {u.nextSessionDate ? ` · الجلسة الجاية: ${dayLabel(u.nextSessionDate, vp.today)} ${fmtDayShort.format(parseKey(u.nextSessionDate))}` : ""}
              </p>
              {u.note && <p className="mt-1 text-lg text-[var(--text)]">{u.note}</p>}
              {vp.arrange && (
                <button
                  type="button"
                  className="mt-2 flex min-h-11 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
                  onClick={() => vp.confirmDelete("تحيد هاد الجديد؟", () => api.deleteCaseUpdate({ token: vp.token, caseId: caseRow.id, id: u.id }))}
                >
                  <Icon d={I.trash} size={18} /> حيد
                </button>
              )}
            </div>
          ))
        )}
      </div>

      <SectionTitle>رابط الموكّل</SectionTitle>
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <p className="text-base text-[var(--dim)]">
          رابط خاص بهاد الملف بوحدو: الموكّل يشوف آخر جديد والجلسة الجاية والوثائق الناقصة، بلا حساب
          وبلا ما يشوف حتى ملف آخر.
        </p>
        {caseRow.shareToken ? (
          <>
            <p className="mt-3 break-all rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-base font-semibold text-[var(--text)]" dir="ltr">
              {clientShareUrl(caseRow)}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className={`${ghostBtn} flex-1`} onClick={() => void copyText(clientShareUrl(caseRow), "تنسخ الرابط")}>
                نسخ الرابط
              </button>
              {client?.phone && (
                <a href={`${waLink(client.phone)}?text=${encodeURIComponent(waText)}`} target="_blank" rel="noreferrer" className={`${ghostBtn} flex-1`}>
                  صيفط في واتساب
                </a>
              )}
            </div>
            {copied && <p role="status" className="mt-2 text-base font-semibold text-[var(--ok)]">{copied}</p>}
            {vp.arrange && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={`${ghostBtn} flex-1`} disabled={share.isPending} onClick={() => share.mutate("create")}>
                  جدد الرابط (القديم يتحبس)
                </button>
                <button type="button" className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]" disabled={share.isPending} onClick={() => share.mutate("revoke")}>
                  حبس الرابط
                </button>
              </div>
            )}
          </>
        ) : (
          vp.arrange && (
            <button type="button" className={`${primaryBtn} mt-3`} disabled={share.isPending} onClick={() => share.mutate("create")}>
              صايب رابط الموكّل
            </button>
          )
        )}
      </div>
    </>
  );
}

/* ---------- Case detail ---------- */
function CaseDetail({ vp, caseRow, onBack }: { vp: VP; caseRow: CaseRow; onBack: () => void }) {
  const invalidate = useInvalidate();
  const { clientById } = maps(vp.data);
  const client = clientById.get(caseRow.clientId);
  const sessions = vp.data.sessions
    .filter((s) => s.caseId === caseRow.id)
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  const docs = vp.data.documents.filter((d) => d.caseId === caseRow.id);
  const caseFiles = vp.data.files.filter((f) => f.caseId === caseRow.id);
  const caseSavedDocs = vp.data.savedDocuments.filter((d) => d.caseId === caseRow.id);
  const tasks = vp.data.tasks.filter((t) => t.caseId === caseRow.id && !t.done);
  const setDocStatus = useMutation({
    mutationFn: (d: Doc) =>
      api.saveDocument({ token: vp.token, id: d.id, caseId: d.caseId, name: d.name, status: d.status, notes: d.notes }),
    onSuccess: invalidate,
    onError: () => {},
  });

  return (
    <div>
      <button type="button" onClick={onBack} className="flex min-h-12 items-center gap-2 text-lg font-bold text-[var(--brass)]">
        <Icon d={I.back} size={22} /> رجع
      </button>
      <div className="mt-2 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-[var(--text)]">{client?.name ?? "—"}</h1>
            <p className="text-lg text-[var(--dim)]">
              {caseRow.subject} · {caseRow.caseType}
            </p>
          </div>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <Badge tone={caseRow.status === "open" ? "brass" : caseRow.status === "judged" ? "ok" : "dim"}>
              {STATUS_LABEL[caseRow.status]}
            </Badge>
            {caseRow.archived && <Badge tone="dim">ملف منتهي — في الأرشيف</Badge>}
          </span>
        </div>
        {caseRow.archived && (
          <p className="mt-3 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-base font-semibold text-[var(--dim)]">
            هاد الملف منتهي ومؤرشف بـ«انتهاء الملف»: ما كيبانش في الملفات النشيطة ولا الجلسات ولا التنبيهات، وبياناتو ووثائقو باقيين كاملين هنا.
          </p>
        )}
        <dl className="mt-4 grid grid-cols-2 gap-3 text-base">
          {caseRow.court && (
            <div>
              <dt className="font-semibold text-[var(--dim)]">المحكمة</dt>
              <dd className="text-lg font-semibold text-[var(--text)]">{caseRow.court}</dd>
            </div>
          )}
          {caseRow.caseNumber && (
            <div>
              <dt className="font-semibold text-[var(--dim)]">رقم الملف</dt>
              <dd className="text-lg font-semibold text-[var(--text)]">{caseRow.caseNumber}</dd>
            </div>
          )}
          {caseRow.opponent && (
            <div>
              <dt className="font-semibold text-[var(--dim)]">الخصم</dt>
              <dd className="text-lg font-semibold text-[var(--text)]">{caseRow.opponent}</dd>
            </div>
          )}
          {client?.phone && (
            <div>
              <dt className="font-semibold text-[var(--dim)]">هاتف الموكّل</dt>
              <dd className="text-lg font-semibold text-[var(--text)]" dir="ltr">
                {client.phone}
              </dd>
            </div>
          )}
        </dl>
        {caseRow.notes && <p className="mt-3 text-lg text-[var(--text)]">{caseRow.notes}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {client?.phone && (
            <>
              <a href={telLink(client.phone)} className={`${ghostBtn} flex-1`}>
                <Icon d={I.phone} size={20} /> عيط للموكّل
              </a>
              <a href={waLink(client.phone)} target="_blank" rel="noreferrer" className={`${ghostBtn} flex-1`}>
                واتساب
              </a>
            </>
          )}
          {vp.arrange && (
            <button type="button" className={`${ghostBtn} flex-1`} onClick={() => vp.setSheet({ kind: "case", caseRow })}>
              <Icon d={I.edit} size={20} /> عدل الملف
            </button>
          )}
          <ArchiveCaseButton vp={vp} caseRow={caseRow} wide />
        </div>
      </div>

      <CaseUpdatesAndShare vp={vp} caseRow={caseRow} client={client} />
      <CaseExtras vp={vp} caseRow={caseRow} client={client} />

      <SectionTitle
        action={
          vp.arrange ? (
            <AddButton label="جلسة" onClick={() => vp.setSheet({ kind: "session", caseId: caseRow.id })} />
          ) : undefined
        }
      >
        الجلسات
      </SectionTitle>
      {sessions.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
          ما كاينة حتى جلسة مرتبة لهاد الملف.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {sessions.map((s) => (
            <div key={s.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-lg font-bold text-[var(--text)]">
                  {dayLabel(s.date, vp.today)} · {fmtDay.format(parseKey(s.date))}
                  {s.time ? ` · ${s.time}` : ""}
                </p>
                {s.done ? <Badge tone="ok">دازت</Badge> : s.date < vp.today ? <Badge tone="danger">فاتت</Badge> : <Badge tone="brass">جاية</Badge>}
              </div>
              {s.courtroom && <p className="mt-1 text-base text-[var(--dim)]">القاعة: {s.courtroom}</p>}
              {s.result && <p className="mt-1 text-lg text-[var(--text)]">{s.result}</p>}
              {s.postponeReason && <p className="mt-1 text-base font-semibold text-[var(--brass)]">تأجلت: {s.postponeReason}</p>}
              {client?.phone && !s.done && (
                <a className="mt-2 inline-flex min-h-11 items-center rounded-xl bg-[#1faa55] px-4 text-base font-bold text-white"
                  target="_blank" rel="noreferrer"
                  href={`${waLink(client.phone)}?text=${encodeURIComponent(`السلام، كنفكركم بالجلسة ديالكم نهار ${fmtDay.format(parseKey(s.date))}${s.time ? ` مع ${s.time}` : ""}${caseRow.court ? ` في ${caseRow.court}` : ""}${s.courtroom ? `، القاعة ${s.courtroom}` : ""}.`)}`}>
                  ميساج واتساب للموكّل (بلا تفاصيل القضية)
                </a>
              )}
              {vp.arrange && (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--surface-alt)] px-4 text-base font-bold text-[var(--text)]"
                    onClick={() => vp.setSheet({ kind: "session", caseId: caseRow.id, session: s })}
                  >
                    <Icon d={I.edit} size={18} /> عدل
                  </button>
                  <button
                    type="button"
                    aria-label="حيد الجلسة"
                    className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
                    onClick={() =>
                      vp.confirmDelete("تحيد هاد الجلسة؟", (reason) => api.deleteSession({ token: vp.token, id: s.id, reason }), true)
                    }
                  >
                    <Icon d={I.trash} size={18} /> حيد
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <SectionTitle
        action={
          vp.arrange ? (
            <AddButton label="وثيقة" onClick={() => vp.setSheet({ kind: "document", caseId: caseRow.id })} />
          ) : undefined
        }
      >
        الوثائق
      </SectionTitle>
      {docs.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
          ما كاينة حتى وثيقة في اللائحة.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {docs.map((d) => (
            <div key={d.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 truncate text-lg font-bold text-[var(--text)]">{d.name}</p>
                <Badge tone={d.status === "missing" ? "danger" : d.status === "received" ? "brass" : "ok"}>
                  {DOC_LABEL[d.status]}
                </Badge>
              </div>
              {d.notes && <p className="mt-1 text-base text-[var(--dim)]">{d.notes}</p>}
              {vp.arrange && (
                <>
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {(Object.keys(DOC_LABEL) as Doc["status"][]).map((s) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={d.status === s}
                        aria-label={`${d.name}: ${DOC_LABEL[s]}`}
                        disabled={setDocStatus.isPending}
                        onClick={() => setDocStatus.mutate({ ...d, status: s })}
                        className={`min-h-12 rounded-xl text-base font-bold ${
                          d.status === s
                            ? "bg-[var(--accent)] text-[var(--on-accent)]"
                            : "bg-[var(--surface-alt)] text-[var(--text)]"
                        }`}
                      >
                        {DOC_LABEL[s]}
                      </button>
                    ))}
                  </div>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--surface-alt)] px-4 text-base font-bold text-[var(--text)]"
                      onClick={() => vp.setSheet({ kind: "document", caseId: caseRow.id, doc: d })}
                    >
                      <Icon d={I.edit} size={18} /> عدل
                    </button>
                    <button
                      type="button"
                      aria-label={`حيد الوثيقة ${d.name}`}
                      className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
                      onClick={() =>
                        vp.confirmDelete(`تحيد الوثيقة «${d.name}»؟`, () => api.deleteDocument({ token: vp.token, id: d.id }))
                      }
                    >
                      <Icon d={I.trash} size={18} /> حيد
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      <SectionTitle
        action={
          vp.arrange ? (
            <AddButton
              label="صور وثيقة"
              onClick={() =>
                vp.setSheet({ kind: "upload", clientId: caseRow.clientId, caseId: caseRow.id })
              }
            />
          ) : undefined
        }
      >
        وثائق هاد القضية المصورة
      </SectionTitle>
      {caseFiles.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
          مازال ما تصورات حتى وثيقة لهاد القضية.
        </p>
      ) : (
        <>
          <FileGrid files={caseFiles} vp={vp} />
          <div className="mt-3">
            <CombinedPrintButton
              title={`وثائق ${client?.name ?? ""} - ${caseRow.subject}`}
              subtitle={caseRow.caseNumber ? `رقم الملف: ${caseRow.caseNumber}` : caseRow.subject}
              files={caseFiles}
              label="أوراق القضية كاملة للطبع"
            />
          </div>
        </>
      )}
      <div className="mt-4 flex flex-col gap-3">
        <button
          type="button"
          className={primaryBtn}
          onClick={() =>
            vp.setSheet({ kind: "templatePicker", clientId: caseRow.clientId, caseId: caseRow.id })
          }
        >
          <Icon d={I.file} /> عمر نموذج لهاد القضية
        </button>
        {caseSavedDocs.map((d) => (
          <SavedDocRow key={d.id} vp={vp} doc={d} />
        ))}
      </div>

      {tasks.length > 0 && (
        <>
          <SectionTitle>مهام هاد الملف</SectionTitle>
          <div className="flex flex-col gap-3">
            {tasks.map((t) => (
              <div key={t.id}>
                <p className="mb-1 text-base font-bold text-[var(--dim)]">
                  {dayLabel(t.date, vp.today)} · {fmtDayShort.format(parseKey(t.date))}
                </p>
                <TaskRow
                  task={t}
                  overdue={t.date < vp.today}
                  arrange={vp.arrange}
                  onToggle={vp.toggleTask}
                  onEdit={(task) => vp.setSheet({ kind: "task", task })}
            data={vp.data}
                />
              </div>
            ))}
          </div>
        </>
      )}

      {vp.arrange && (
        <div className="mt-8 flex flex-col gap-3">
          <button
            type="button"
            className={ghostBtn}
            onClick={() => vp.setSheet({ kind: "task", caseId: caseRow.id })}
          >
            <Icon d={I.plus} size={20} /> زيد مهمة لهاد الملف
          </button>
          {vp.data.office?.isOwner ? (
          <button
            type="button"
            className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
            onClick={() =>
              vp.confirmDelete(
                `تحيد ملف «${caseRow.subject}» ديال ${client?.name ?? ""}؟ الوثائق المصورة غادي تبقى مجموعة عند الموكّل.`,
                async () => {
                  await api.deleteCase({ token: vp.token, id: caseRow.id });
                  onBack();
                },
              )
            }
          >
            <Icon d={I.trash} size={20} /> حيد الملف
          </button>
          ) : (
            <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-center text-base font-semibold text-[var(--dim)]">
              حذف الملف غير لمول المكتب.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- Client detail: بيانات الموكّل وقضاياه ووثائق كل قضية ---------- */
function ClientDetail({ vp, client, onBack }: { vp: VP; client: Client; onBack: () => void }) {
  const cases = vp.data.cases.filter((c) => c.clientId === client.id && !c.archived);
  const finishedCases = vp.data.cases.filter((c) => c.clientId === client.id && c.archived);
  const allFiles = vp.data.files.filter((f) => f.clientId === client.id);
  const generalFiles = allFiles.filter((f) => !f.caseId);
  const savedDocs = vp.data.savedDocuments.filter((d) => d.clientId === client.id);
  const split = splitName(client);
  return (
    <div>
      <button type="button" onClick={onBack} className="flex min-h-12 items-center gap-2 text-lg font-bold text-[var(--brass)]">
        <Icon d={I.back} size={22} /> رجع
      </button>
      <div className="mt-2 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <p className="text-base font-bold text-[var(--brass)]">بيانات الموكّل</p>
        <h1 className="mt-1 text-2xl font-bold text-[var(--text)]">{client.name}</h1>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-base">
          <div>
            <dt className="font-semibold text-[var(--dim)]">الاسم الشخصي</dt>
            <dd className="text-lg font-semibold text-[var(--text)]">{split.first || "—"}</dd>
          </div>
          <div>
            <dt className="font-semibold text-[var(--dim)]">الاسم العائلي</dt>
            <dd className="text-lg font-semibold text-[var(--text)]">{split.last || "—"}</dd>
          </div>
          {client.cin && (
            <div>
              <dt className="font-semibold text-[var(--dim)]">بطاقة التعريف (CIN)</dt>
              <dd className="text-lg font-semibold text-[var(--text)]">{client.cin}</dd>
            </div>
          )}
          {client.phone && (
            <div>
              <dt className="font-semibold text-[var(--dim)]">الهاتف</dt>
              <dd className="text-lg font-semibold text-[var(--text)]" dir="ltr">
                {client.phone}
              </dd>
            </div>
          )}
          {client.address && (
            <div className="col-span-2">
              <dt className="font-semibold text-[var(--dim)]">العنوان</dt>
              <dd className="text-lg font-semibold text-[var(--text)]">{client.address}</dd>
            </div>
          )}
        </dl>
        {(!client.cin || !client.address) && vp.arrange && (
          <p className="mt-3 rounded-xl bg-[var(--brass-bg)] px-3 py-2 text-base font-semibold text-[var(--text)]">
            كمل بيانات {client.name} (بطاقة التعريف والعنوان) باش النماذج تعمر بوحدها بلا ما تعاود
            تكتب.
          </p>
        )}
        {client.notes && <p className="mt-3 text-lg text-[var(--text)]">{client.notes}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {client.phone && (
            <>
              <a href={telLink(client.phone)} className={`${ghostBtn} flex-1`}>
                <Icon d={I.phone} size={20} /> عيط ليه
              </a>
              <a href={waLink(client.phone)} target="_blank" rel="noreferrer" className={`${ghostBtn} flex-1`}>
                واتساب
              </a>
            </>
          )}
          {vp.arrange && (
            <button type="button" className={`${ghostBtn} flex-1`} onClick={() => vp.setSheet({ kind: "client", client })}>
              <Icon d={I.edit} size={20} /> عدل البيانات
            </button>
          )}
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            className={primaryBtn}
            onClick={() => vp.setSheet({ kind: "templatePicker", clientId: client.id })}
          >
            <Icon d={I.file} /> عمر نموذج بهاد الموكّل
          </button>
          {vp.arrange && (
            <button
              type="button"
              className={primaryBtn}
              onClick={() => vp.setSheet({ kind: "upload", clientId: client.id })}
            >
              <Icon d={I.camera} /> صور وثيقة لهاد الموكّل
            </button>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={() => vp.goTab("archive")}
        className="dalil-gold-card mt-4 flex min-h-16 w-full items-center gap-3.5 ps-5 pe-4 py-3.5 text-start"
        aria-label={`أرشيف ${client.name}`}
      >
        <span className="shrink-0 text-[var(--brass)]"><Icon d={I.archive} size={30} /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-bold text-[var(--text)]">أرشيف {client.name}</span>
          <span className="block text-base text-[var(--dim)]">
            {allFiles.length} وثيقة مصنفة بالنوع والسنة والملف
            {allFiles.length > 0
              ? ` · من ${Math.min(...allFiles.map((f) => f.archiveYear))} حتى ${Math.max(...allFiles.map((f) => f.archiveYear))}`
              : ""}
          </span>
        </span>
        <span className="shrink-0 text-[var(--dim)]"><Icon d={I.chevL} size={22} /></span>
      </button>

      <SectionTitle
        action={
          vp.arrange ? (
            <AddButton label="قضية" onClick={() => vp.setSheet({ kind: "case", clientId: client.id })} />
          ) : undefined
        }
      >
        قضايا {client.name} ووثائق كل قضية
      </SectionTitle>
      <div className="flex flex-col gap-5">
        {cases.map((c) => {
          const caseFiles = allFiles.filter((f) => f.caseId === c.id);
          const caseSaved = savedDocs.filter((d) => d.caseId === c.id);
          return (
            <section key={c.id} className="flex flex-col gap-3">
              <CaseCard vp={vp} caseRow={c} />
              {caseFiles.length > 0 ? (
                <>
                  <FileGrid files={caseFiles} vp={vp} />
                  <div className="flex flex-wrap gap-2">
                    <CombinedPrintButton
                      title={`وثائق ${client.name} - ${c.subject}`}
                      subtitle={c.caseNumber ? `رقم الملف: ${c.caseNumber}` : c.subject}
                      files={caseFiles}
                      label="أوراق القضية للطبع"
                    />
                    {vp.arrange && (
                      <button
                        type="button"
                        className={ghostBtn}
                        onClick={() =>
                          vp.setSheet({ kind: "upload", clientId: client.id, caseId: c.id })
                        }
                      >
                        <Icon d={I.camera} size={20} /> زيد صورة للقضية
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-base text-[var(--dim)]">
                  ما كاينة حتى وثيقة مصورة لهاد القضية حتى دابا.
                  {vp.arrange ? " صور وثائقها وغادي تجمع هنا." : ""}
                </p>
              )}
              {caseSaved.map((d) => (
                <SavedDocRow key={d.id} vp={vp} doc={d} />
              ))}
            </section>
          );
        })}
        {cases.length === 0 && (
          <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
            {finishedCases.length > 0
              ? "ما بقى عند هاد الموكّل حتى ملف نشيط، ملفاتو منتهية لتحت."
              : "هاد الموكّل ما عندو حتى قضية حتى دابا."}
          </p>
        )}
      </div>

      {finishedCases.length > 0 && (
        <>
          <SectionTitle>ملفات منتهية ديال {client.name}</SectionTitle>
          <p className="-mt-2 mb-3 text-base text-[var(--dim)]">
            سالينا معاهم بـ«انتهاء الملف» ومشاو للأرشيف بلا حذف. رجع أي ملف للنشيطة بضغطة على «رجعو للنشيطة» حداه.
          </p>
          <div className="flex flex-col gap-3">
            {finishedCases.map((c) => (
              <CaseCard key={c.id} vp={vp} caseRow={c} />
            ))}
          </div>
        </>
      )}


      <SectionTitle
        action={
          vp.arrange ? (
            <AddButton label="صور وثيقة" onClick={() => vp.setSheet({ kind: "upload", clientId: client.id })} />
          ) : undefined
        }
      >
        وثائق عامة ديال {client.name}
      </SectionTitle>
      {generalFiles.length > 0 ? (
        <>
          <FileGrid files={generalFiles} vp={vp} />
          <div className="mt-3 flex flex-wrap gap-2">
            <CombinedPrintButton
              title={`وثائق ${client.name}`}
              subtitle={`${generalFiles.length} وثيقة عامة مرتبة`}
              files={generalFiles}
              label="الأوراق العامة للطبع"
            />
          </div>
        </>
      ) : (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-base text-[var(--dim)]">
          ما كاينة حتى وثيقة عامة مرتبة. الوثائق كاملة مرتبطة بالقضايا اللي الفوق.
        </p>
      )}

      {savedDocs.filter((d) => !d.caseId).length > 0 && (
        <>
          <SectionTitle>وثائق معمرة محفوظة عند {client.name}</SectionTitle>
          <div className="flex flex-col gap-3">
            {savedDocs.filter((d) => !d.caseId).map((d) => (
              <SavedDocRow key={d.id} vp={vp} doc={d} />
            ))}
          </div>
        </>
      )}

      {vp.arrange && vp.data.office?.isOwner && (
        <div className="mt-8">
          <button
            type="button"
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
            onClick={() =>
              vp.confirmDelete(
                `تحيد الموكّل «${client.name}» ووثائقه المصورة كاملين؟`,
                async () => {
                  await api.deleteClient({ token: vp.token, id: client.id });
                  onBack();
                },
              )
            }
          >
            <Icon d={I.trash} size={20} /> حيد الموكّل
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------- client documents: photographed files + templates ---------- */
const FILE_CATEGORIES = [
  "بطاقة التعريف الوطنية",
  "عقد",
  "حكم",
  "شهادة",
  "محضر",
  "وكالة",
  "تصريح بالشرف",
  "مقال / شكاية",
  "وصل / فاتورة",
  "عقد الزواج",
  "خبرة",
  "تبليغ",
  "صورة وثيقة",
  "أخرى",
];
const isImageFile = (f: ClientFile) => f.contentType.startsWith("image/");
const isPdfFile = (f: ClientFile) => f.contentType === "application/pdf";
const fmtFileDate = new Intl.DateTimeFormat("ar-MA-u-nu-latn", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

function downloadBlobFile(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Copy by selecting a temporary textarea and running the legacy copy
 * command. This must run synchronously inside the tap handler: the async
 * Clipboard API is refused inside the app frame on the father's phone
 * (no clipboard-write permission delegation), while selection copy
 * still works there. Returns false when the phone refuses this too.
 */
function copyViaSelection(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "0";
  ta.style.width = "2em";
  ta.style.height = "2em";
  ta.style.padding = "0";
  ta.style.border = "none";
  ta.style.outline = "none";
  ta.style.boxShadow = "none";
  ta.style.background = "transparent";
  ta.style.fontSize = "16px";
  document.body.appendChild(ta);
  try {
    ta.focus();
    ta.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

async function shareOrDownloadHtml(filename: string, html: string): Promise<string> {
  const file = new File([html], filename, { type: "text/html" });
  const nav = navigator as Navigator & {
    canShare?: (data: { files: File[] }) => boolean;
    share?: (data: { files: File[]; title?: string }) => Promise<void>;
  };
  if (nav.canShare && nav.share && nav.canShare({ files: [file] })) {
    await nav.share({ files: [file], title: filename });
    return "تصيفطات الورقة. اللي غادي يطبعها يفتحها في كروم ويدير طباعة.";
  }
  downloadBlobFile(filename, file);
  return "تنزلات الورقة في الهاتف. افتحها في كروم واطبعها، ولا صيفطها لبلاصة الفوطوكوبي.";
}

/** Shrink phone photos before upload so filing is fast and storage stays light. */
async function prepareUpload(
  file: File,
): Promise<{ dataBase64: string; mimeType: string }> {
  if (file.type === "application/pdf") {
    if (file.size > 2.8 * 1024 * 1024) {
      throw new Error(`«${file.name}» كبير بزاف، قسمو ولا صغرو قبل ما ترفعو`);
    }
    return fileToBase64(file);
  }
  if (file.type.startsWith("image/")) {
    try {
      const bitmap = await createImageBitmap(file);
      const stages: [number, number][] = [
        [1800, 0.85],
        [1600, 0.8],
        [1400, 0.75],
        [1200, 0.7],
        [1000, 0.65],
      ];
      let encoded: { dataBase64: string; mimeType: string } | null = null;
      for (const [maxDim, quality] of stages) {
        const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) throw new Error("canvas");
        ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", quality),
        );
        if (!blob) throw new Error("canvas");
        encoded = await fileToBase64(blob);
        if (blob.size <= 2.8 * 1024 * 1024) break;
      }
      bitmap.close();
      if (!encoded) throw new Error("canvas");
      return { dataBase64: encoded.dataBase64, mimeType: "image/jpeg" };
    } catch {
      if (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type) && file.size <= 2.8 * 1024 * 1024) {
        return fileToBase64(file);
      }
      throw new Error(
        `«${file.name}» ما قدرناش نقراوه ولا كبير بزاف. حول الصورة لـJPG ولا صورها بالكاميرا من هنا`,
      );
    }
  }
  throw new Error(`«${file.name}» ماشي صورة ولا PDF`);
}

function FileThumb({
  file,
  group,
  vp,
}: {
  file: ClientFile;
  group: ClientFile[];
  vp: VP;
}) {
  return (
    <button
      type="button"
      onClick={() => vp.openFile(file, group)}
      aria-label={`شوف الوثيقة: ${file.title}`}
      className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-start"
    >
      {isImageFile(file) ? (
        <img src={file.url} alt={file.title} className="h-32 w-full object-cover" loading="lazy" />
      ) : (
        <span className="flex h-32 w-full flex-col items-center justify-center gap-1 bg-[var(--danger-bg)] text-[var(--danger)]">
          <Icon d={I.file} size={40} />
          <span className="text-base font-bold">PDF</span>
        </span>
      )}
      <span className="block truncate px-3 py-2 text-base font-bold text-[var(--text)]">
        {file.title}
      </span>
      <span className="block truncate px-3 pb-2 text-sm text-[var(--dim)]">{file.category}</span>
    </button>
  );
}

function FileGrid({ files, vp }: { files: ClientFile[]; vp: VP }) {
  if (files.length === 0) return null;
  return (
    <div className="grid grid-cols-3 gap-3">
      {files.map((f) => (
        <FileThumb key={f.id} file={f} group={files} vp={vp} />
      ))}
    </div>
  );
}

/** All photographed pages of a client/case as one tidy print file. */
function CombinedPrintButton({
  title,
  subtitle,
  files,
  label,
}: {
  title: string;
  subtitle: string;
  files: ClientFile[];
  label: string;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const images = files.filter(isImageFile);
  if (images.length === 0) return null;
  const run = async () => {
    setBusy(true);
    setErr("");
    try {
      const items: { title: string; dataUrl: string }[] = [];
      for (const f of images) {
        const res = await fetch(f.url);
        if (!res.ok) throw new Error("fetch");
        const blob = await res.blob();
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("read"));
          reader.readAsDataURL(blob);
        });
        items.push({ title: f.title, dataUrl });
      }
      const html = imagesToPrintHtml(title, subtitle, items);
      await reviewedPrintHtml(`${title}.html`, html);
    } catch {
      setErr("ما قدرناش نجمعو الأوراق، عاود المحاولة");
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex flex-col gap-1">
      <button type="button" className={ghostBtn} disabled={busy} onClick={run}>
        <Icon d={I.printer} size={20} /> {busy ? "كيجمع الأوراق…" : label}
      </button>
      {err && (
        <span role="alert" className="text-base font-semibold text-[var(--danger)]">
          {err}
        </span>
      )}
    </span>
  );
}

function SavedDocRow({ vp, doc }: { vp: VP; doc: SavedDoc }) {
  const invalidate = useInvalidate();
  const isOwner = !!vp.data.office?.isOwner;
  const { clientById, caseById } = maps(vp.data);
  const client = doc.clientId ? clientById.get(doc.clientId) : undefined;
  const caseRow = doc.caseId ? caseById.get(doc.caseId) : undefined;
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <span className="text-[var(--brass)]">
        <Icon d={I.file} size={28} />
      </span>
      <button
        type="button"
        className="min-w-0 flex-1 text-start"
        aria-label={`افتح الوثيقة: ${doc.title}`}
        onClick={() =>
          vp.setSheet({
            kind: "template",
            templateKey: doc.templateKey,
            clientId: doc.clientId ?? undefined,
            caseId: doc.caseId ?? undefined,
            savedId: doc.id,
          })
        }
      >
        <span className="block truncate text-lg font-bold text-[var(--text)]">{doc.title}</span>
        <span className="block text-base text-[var(--dim)]">
          {[client?.name, caseRow?.subject, fmtFileDate.format(new Date(doc.updatedAt))]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {doc.finalized && (
          <span className="mt-1 inline-block"><Badge tone="ok">وثيقة واجدة</Badge></span>
        )}
      </button>
      {vp.arrange && isOwner && (
        <button
          type="button"
          aria-label={doc.finalized ? `حل الوثيقة: ${doc.title}` : `سد الوثيقة واجدة: ${doc.title}`}
          className="flex min-h-12 shrink-0 items-center justify-center rounded-xl bg-[var(--brass-bg)] px-3 text-base font-bold text-[var(--brass)]"
          onClick={async () => {
            await api.saveFilledDocument({
              token: vp.token, id: doc.id, clientId: doc.clientId, caseId: doc.caseId,
              templateKey: doc.templateKey, title: doc.title,
              fieldsJson: doc.fieldsJson, finalized: !doc.finalized,
            });
            invalidate();
          }}
        >
          {doc.finalized ? "رجعها مسودة" : "وثيقة واجدة"}
        </button>
      )}
      {vp.arrange && (isOwner || !doc.finalized) && (
        <button
          type="button"
          aria-label={`حيد الوثيقة المحفوظة: ${doc.title}`}
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[var(--danger-bg)] text-[var(--danger)]"
          onClick={() =>
            vp.confirmDelete(`تحيد الوثيقة المحفوظة «${doc.title}»؟`, () =>
              api.deleteFilledDocument({ token: vp.token, id: doc.id }),
            )
          }
        >
          <Icon d={I.trash} size={20} />
        </button>
      )}
    </div>
  );
}

function UploadForm({
  data,
  presetClientId,
  presetCaseId,
  token,
  onClose,
  onDone,
}: {
  data: Data;
  presetClientId?: number;
  presetCaseId?: number;
  token: string;
  onClose: () => void;
  onDone: (clientId: number) => void;
}) {
  const invalidate = useInvalidate();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const presetCase = presetCaseId ? data.cases.find((c) => c.id === presetCaseId) : undefined;
  const [clientSel, setClientSel] = useState<string>(
    presetCase
      ? String(presetCase.clientId)
      : presetClientId
        ? String(presetClientId)
        : data.clients[0]
          ? String(data.clients[0].id)
          : "new",
  );
  const [newFirst, setNewFirst] = useState("");
  const [newLast, setNewLast] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newCin, setNewCin] = useState("");
  const [caseSel, setCaseSel] = useState<string>(presetCaseId ? String(presetCaseId) : "");
  const [newCaseSubject, setNewCaseSubject] = useState("");
  const [category, setCategory] = useState("صورة وثيقة");
  const [archiveYear, setArchiveYear] = useState(String(new Date().getFullYear()));
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [picked, setPicked] = useState<File[]>([]);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [conflictConfirmed, setConflictConfirmed] = useState(false);
  const [uploadRequestIds] = useState(() => new Map<string,string>());

  const clientCases =
    clientSel === "new" ? [] : data.cases.filter((c) => c.clientId === Number(clientSel));

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    setPicked((prev) => [...prev, ...Array.from(list)]);
    setErr("");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (clientSel === "new" && !newFirst.trim() && !newLast.trim())
      return setErr("خاص الاسم والاسم العائلي ديال الموكّل الجديد");
    if (caseSel === "new" && !newCaseSubject.trim())
      return setErr("خاص موضوع القضية الجديدة");
    if (picked.length === 0) return setErr("صور الوثيقة ولا اختارها من الهاتف أولا");
    setErr("");
    try {
      let clientId: number | null = clientSel === "new" ? null : Number(clientSel);
      let caseId: number | null =
        caseSel && caseSel !== "new" ? Number(caseSel) : null;
      for (let i = 0; i < picked.length; i++) {
        const file = picked[i];
        if (!file) continue;
        setBusy(`كيترفع ${i + 1} من ${picked.length}…`);
        const prepared = await prepareUpload(file);
        const baseTitle = title.trim() || category;
        const reqKey = `${i}:${file.name}:${file.size}:${file.lastModified}`;
        if (!uploadRequestIds.has(reqKey)) uploadRequestIds.set(reqKey, crypto.randomUUID());
        const result = await api.uploadClientFile({
          token, clientRequestId: uploadRequestIds.get(reqKey), conflictConfirmed,
          clientId,
          newClientFirstName: clientId ? "" : newFirst.trim(),
          newClientLastName: clientId ? "" : newLast.trim(),
          newClientPhone: clientId ? "" : newPhone,
          newClientCin: clientId ? "" : newCin,
          caseId,
          newCaseSubject: caseId ? "" : caseSel === "new" ? newCaseSubject.trim() : "",
          newCaseCourt: "",
          title: picked.length > 1 ? `${baseTitle} - صفحة ${i + 1}` : baseTitle,
          category,
          archiveYear: Number(archiveYear) || new Date().getFullYear(),
          notes,
          fileName: file.name,
          mimeType: prepared.mimeType,
          dataBase64: prepared.dataBase64,
        });
        clientId = result.clientId;
        caseId = result.caseId;
      }
      invalidate();
      if (clientId) onDone(clientId);
      else onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "وقع مشكل، عاود المحاولة");
    } finally {
      setBusy("");
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-semibold text-[var(--text)]">
        صور وثائق الموكّل، وغادي يدخلو لأرشيفو مصنفين بالنوع والسنة، وكل قضية بالوثائق ديالها. تقدر تصيفط
        بزاف ديال الصفحات مرة وحدة.
      </p>
      <Field label="الموكّل *">
        <select
          aria-label="الموكّل صاحب الوثيقة"
          className={inputCls}
          value={clientSel}
          onChange={(e) => {
            setClientSel(e.target.value);
            setCaseSel("");
          }}
        >
          {data.clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <option value="new">+ موكّل جديد</option>
        </select>
      </Field>
      {clientSel === "new" && (
        <div className="flex flex-col gap-4 rounded-2xl bg-[var(--surface-alt)] p-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="الاسم الشخصي *">
              <input {...FIELDS.uploadClientFile.newClientFirstName} aria-label="الاسم الشخصي ديال الموكّل الجديد" className={inputCls} value={newFirst} onChange={(e) => setNewFirst(e.target.value)} />
            </Field>
            <Field label="الاسم العائلي *">
              <input {...FIELDS.uploadClientFile.newClientLastName} aria-label="الاسم العائلي الموكّل الجديد" className={inputCls} value={newLast} onChange={(e) => setNewLast(e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="الهاتف">
              <input {...FIELDS.uploadClientFile.newClientPhone} aria-label="هاتف الموكّل الجديد" className={inputCls} dir="ltr" inputMode="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
            </Field>
            <Field label="بطاقة التعريف (CIN)">
              <input {...FIELDS.uploadClientFile.newClientCin} aria-label="بطاقة تعريف الموكّل الجديد" className={inputCls} value={newCin} onChange={(e) => setNewCin(e.target.value)} />
            </Field>
          </div>
        </div>
      )}
      <Field label="القضية (اختياري)">
        <select
          aria-label="القضية ديال الوثيقة"
          className={inputCls}
          value={caseSel}
          onChange={(e) => setCaseSel(e.target.value)}
        >
          <option value="">وثيقة عامة ديال الموكّل</option>
          {clientCases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.subject}
              {c.caseNumber ? ` · ${c.caseNumber}` : ""}
            </option>
          ))}
          <option value="new">+ قضية جديدة</option>
        </select>
      </Field>
      {caseSel === "new" && (
        <Field label="موضوع القضية الجديدة *">
          <input {...FIELDS.uploadClientFile.newCaseSubject} aria-label="موضوع القضية الجديدة" className={inputCls} value={newCaseSubject} onChange={(e) => setNewCaseSubject(e.target.value)} placeholder="مثال: طلاق، كراء، تعويض…" />
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="نوع الوثيقة">
          <select aria-label="نوع الوثيقة" className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}>
            {FILE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </Field>
        <Field label="عنوان الوثيقة">
          <input {...FIELDS.uploadClientFile.title} aria-label="عنوان الوثيقة" className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثال: عقد الكراء" />
        </Field>
      </div>

      <Field label="سنة الأرشيف (سنة الوثيقة، حتى إلا كانت قديمة)">
        <input
          aria-label="سنة الأرشيف"
          className={inputCls}
          dir="ltr"
          inputMode="numeric"
          value={archiveYear}
          onChange={(e) => setArchiveYear(e.target.value)}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <label
          htmlFor={`cam-${uid}`}
          className="flex min-h-16 cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-3 text-lg font-bold text-[var(--on-accent)]"
        >
          <Icon d={I.camera} /> صور بالكاميرا
        </label>
        <input
          id={`cam-${uid}`}
          aria-label="صور الوثيقة بالكاميرا"
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <label
          htmlFor={`pick-${uid}`}
          className="flex min-h-16 cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3 text-lg font-bold text-[var(--text)]"
        >
          <Icon d={I.image} /> اختار صور / PDF
        </label>
        <input
          id={`pick-${uid}`}
          aria-label="اختار صور الوثائق ولا PDF"
          type="file"
          accept="image/*,application/pdf"
          multiple
          className="sr-only"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {picked.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-base font-bold text-[var(--text)]">
            {picked.length} {picked.length === 1 ? "صفحة واجدة" : "صفحات واجدين"} للرفع:
          </p>
          {picked.map((f, i) => (
            <div
              key={`${f.name}-${i}`}
              className="flex items-center gap-3 rounded-xl bg-[var(--surface-alt)] px-3 py-2"
            >
              <span className="min-w-0 flex-1 truncate text-base text-[var(--text)]">
                صفحة {i + 1}: {f.name}
              </span>
              <button
                type="button"
                aria-label={`حيد الصفحة ${i + 1}`}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--danger-bg)] text-[var(--danger)]"
                onClick={() => setPicked((prev) => prev.filter((_, j) => j !== i))}
              >
                <Icon d={I.x} size={18} />
              </button>
            </div>
          ))}
        </div>
      )}

      <Field label="ملاحظات (اختياري)">
        <textarea {...FIELDS.uploadClientFile.notes} aria-label="ملاحظات الوثيقة" className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        {clientSel === "new" && (
          <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl bg-[var(--surface-alt)] px-4 font-bold text-[var(--text)]">
            <input type="checkbox" className="h-7 w-7" checked={conflictConfirmed} onChange={(e) => setConflictConfirmed(e.target.checked)} />
            قلبت على تضارب/تكرار الموكّل الجديد (إلا بان تنبيه)
          </label>
        )}
      </Field>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={!!busy}>
        <Icon d={I.download} /> {busy || "حفظ الوثائق عند الموكّل"}
      </button>
    </form>
  );
}

function FileEditForm({
  data,
  file,
  token,
  onClose,
}: {
  data: Data;
  file: ClientFile;
  token: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const [title, setTitle] = useState(file.title);
  const [category, setCategory] = useState(file.category);
  const [archiveYear, setArchiveYear] = useState(String(file.archiveYear));
  const [notes, setNotes] = useState(file.notes);
  const [clientSel, setClientSel] = useState(String(file.clientId));
  const [caseSel, setCaseSel] = useState(file.caseId ? String(file.caseId) : "");
  const [err, setErr] = useState("");
  const clientCases = data.cases.filter((c) => c.clientId === Number(clientSel));
  const save = useMutation({
    mutationFn: () =>
      api.updateClientFile({
        token,
        id: file.id,
        clientId: Number(clientSel),
        caseId: caseSel ? Number(caseSel) : null,
        title: title.trim(),
        category,
        archiveYear: Number(archiveYear) || file.archiveYear,
        notes,
      }),
    onSuccess: () => {
      invalidate();
      onClose();
    },
    onError: (e) => setErr(e.message),
  });
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!title.trim()) return setErr("خاص عنوان الوثيقة");
        save.mutate();
      }}
      className="flex flex-col gap-4"
    >
      {isImageFile(file) && (
        <img src={file.url} alt={file.title} className="max-h-64 w-full rounded-2xl object-contain bg-[var(--surface-alt)]" />
      )}
      <Field label="عنوان الوثيقة *">
        <input {...FIELDS.updateClientFile.title} aria-label="عنوان الوثيقة" className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="نوع الوثيقة">
        <select aria-label="نوع الوثيقة" className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}>
          {FILE_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
          {!FILE_CATEGORIES.includes(category) && <option value={category}>{category}</option>}
        </select>
      </Field>
      <Field label="سنة الأرشيف">
        <input
          aria-label="سنة الأرشيف"
          className={inputCls}
          dir="ltr"
          inputMode="numeric"
          value={archiveYear}
          onChange={(e) => setArchiveYear(e.target.value)}
        />
      </Field>
      <Field label="الموكّل">
        <select
          aria-label="الموكّل صاحب الوثيقة"
          className={inputCls}
          value={clientSel}
          onChange={(e) => {
            setClientSel(e.target.value);
            setCaseSel("");
          }}
        >
          {data.clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="القضية">
        <select aria-label="القضية ديال الوثيقة" className={inputCls} value={caseSel} onChange={(e) => setCaseSel(e.target.value)}>
          <option value="">وثيقة عامة ديال الموكّل</option>
          {clientCases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.subject}
            </option>
          ))}
        </select>
      </Field>
      <Field label="ملاحظات">
        <textarea {...FIELDS.updateClientFile.notes} aria-label="ملاحظات الوثيقة" className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={save.isPending}>
        حفظ التعديل
      </button>
    </form>
  );
}


/* True A4 preview: the page is 210x297mm proportions and every size inside
   is in cqw (1cqw = 1% of page width = 2.1mm), so the sheet looks exactly
   like the printed page at any screen width — never stretched or cramped.
   "كبر للقراءة" shows it at real print width, scrollable sideways. */
function SheetPreview({ sheet }: { sheet: SheetData }) {
  const [zoom, setZoom] = useState(false);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-base font-semibold text-[var(--dim)]">
          ورقة A4 — نفس الشكل والحجم ديال الطبع
        </p>
        <button
          type="button"
          aria-label={zoom ? "شوف الورقة كاملة" : "كبر الورقة للقراءة"}
          onClick={() => setZoom((z) => !z)}
          className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-base font-bold text-[var(--text)]"
        >
          {zoom ? "الورقة كاملة" : "كبر للقراءة"}
        </button>
      </div>
      <div className="overflow-x-auto rounded-md bg-neutral-300/60 p-2 dark:bg-neutral-800">
        <div
          className="mx-auto"
          style={{
            width: zoom ? "760px" : "100%",
            containerType: "inline-size",
          }}
        >
          <div
            dir="rtl"
            className="bg-white text-neutral-900 shadow-lg"
            style={{
              fontFamily:
                "'Traditional Arabic','Amiri','Noto Naskh Arabic','Times New Roman',serif",
              minHeight: "141.4cqw",
              padding: "8.1cqw 8.1cqw 7.1cqw",
              fontSize: "2.35cqw",
              lineHeight: 1.95,
            }}
          >
            <div className="text-center font-bold" style={{ lineHeight: 1.7 }}>
              {sheet.header.map((h, i) => (
                <p key={i} style={{ fontSize: i === 0 ? "2.7cqw" : "2.3cqw" }}>
                  {h}
                </p>
              ))}
              <div
                className="mx-auto"
                style={{
                  width: "26cqw",
                  marginTop: "1.2cqw",
                  borderTop: "0.45cqw double #171717",
                }}
              />
            </div>
            <h3
              className="text-center font-bold"
              style={{
                fontSize: "3.5cqw",
                lineHeight: 1.5,
                marginTop: "3.6cqw",
                textDecoration: "underline",
                textDecorationThickness: "0.18cqw",
                textUnderlineOffset: "1.1cqw",
              }}
            >
              {sheet.title}
            </h3>
            {sheet.subtitle && (
              <p
                className="text-center font-bold"
                style={{ fontSize: "2.6cqw", lineHeight: 1.7, marginTop: "1.6cqw" }}
              >
                {sheet.subtitle}
              </p>
            )}
            <table
              className="w-full border-collapse"
              style={{ fontSize: "2.2cqw", lineHeight: 1.7, marginTop: "3.4cqw" }}
            >
              <tbody>
                {sheet.meta.map(([label, value], i) => (
                  <tr key={i}>
                    <td
                      className="border border-neutral-700 bg-neutral-100 font-bold"
                      style={{ width: "33%", padding: "1cqw 1.6cqw", verticalAlign: "top" }}
                    >
                      {label}
                    </td>
                    <td
                      className="border border-neutral-700"
                      style={{ padding: "1cqw 1.6cqw", verticalAlign: "top" }}
                    >
                      {value}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div
              className="flex flex-col"
              style={{ gap: "1.4cqw", marginTop: "3.4cqw" }}
            >
              {sheet.paragraphs.map((p, i) => (
                <p key={i} className="whitespace-pre-line text-justify">
                  {p}
                </p>
              ))}
              {sheet.closing.map((p, i) => (
                <p key={`c${i}`} className="whitespace-pre-line text-justify">
                  {p}
                </p>
              ))}
            </div>
            <p
              className="text-left font-bold"
              style={{ marginTop: "3.8cqw", fontSize: "2.35cqw" }}
            >
              {sheet.placeDate}
            </p>
            <div
              className="flex items-start justify-between"
              style={{ gap: "4cqw", marginTop: "2.4cqw" }}
            >
              <p
                className="whitespace-pre-line text-center font-bold"
                style={{ width: "46%", fontSize: "2.35cqw", lineHeight: 1.7 }}
              >
                {sheet.signatureLabel}
              </p>
              {sheet.stampLabel ? (
                <p
                  className="whitespace-pre-line border border-neutral-700 text-center font-bold"
                  style={{
                    width: "46%",
                    minHeight: "17cqw",
                    padding: "1.6cqw",
                    fontSize: "2.1cqw",
                    lineHeight: 1.7,
                  }}
                >
                  {sheet.stampLabel}
                </p>
              ) : (
                <span style={{ width: "46%" }} />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function defaultsKey(accountId: number | undefined): string {
  return `clerk-doc-defaults-${accountId ?? 0}`;
}
function rememberedDefaults(accountId: number | undefined): Record<string, string> {
  try {
    const raw = localStorage.getItem(defaultsKey(accountId));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof val === "string") out[k] = val;
      }
      return out;
    }
  } catch {
    /* storage unavailable */
  }
  return {};
}

function autoValues(
  data: Data,
  clientId: number | null,
  caseId: number | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  const client = clientId ? data.clients.find((c) => c.id === clientId) : undefined;
  if (client) {
    const split = splitName(client);
    out.fullName = client.name;
    out.firstName = split.first;
    out.lastName = split.last;
    if (client.cin) out.cin = client.cin;
    if (client.address) out.address = client.address;
    if (client.phone) out.phone = client.phone;
  }
  const caseRow = caseId ? data.cases.find((c) => c.id === caseId) : undefined;
  if (caseRow) {
    out.caseSubject = caseRow.subject;
    out.subject = caseRow.subject;
    out.caseSubjectWanted = caseRow.subject;
    out.charges = caseRow.subject;
    if (caseRow.caseNumber) out.caseNumber = caseRow.caseNumber;
    if (caseRow.court) out.court = caseRow.court;
    if (caseRow.opponent) {
      out.opponent = caseRow.opponent;
      out.accused = caseRow.opponent;
      out.debtor = caseRow.opponent;
      out.spouse = caseRow.opponent;
      out.otherParent = caseRow.opponent;
      out.target = caseRow.opponent;
    }
  }
  return out;
}

function TemplateForm({
  data,
  templateKey,
  presetClientId,
  presetCaseId,
  savedId,
  today,
  token,
  onClose,
}: {
  data: Data;
  templateKey: string;
  presetClientId?: number;
  presetCaseId?: number;
  savedId?: number;
  today: string;
  token: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const template = templateByKey(templateKey);
  const saved = savedId ? data.savedDocuments.find((d) => d.id === savedId) : undefined;
  const initialClientId = saved?.clientId ?? presetClientId ?? null;
  const initialCaseId = saved?.caseId ?? presetCaseId ?? null;
  const [clientSel, setClientSel] = useState(initialClientId ? String(initialClientId) : "");
  const [caseSel, setCaseSel] = useState(initialCaseId ? String(initialCaseId) : "");
  const [currentSavedId, setCurrentSavedId] = useState<number | null>(savedId ?? null);
  const [values, setValues] = useState<Record<string, string>>(() => {
    let savedFields: Record<string, string> = {};
    if (saved) {
      try {
        const parsed: unknown = JSON.parse(saved.fieldsJson);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, val] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof val === "string") savedFields[k] = val;
          }
        }
      } catch {
        savedFields = {};
      }
    }
    const selectDefaults: Record<string, string> = {};
    for (const field of template?.fields ?? []) {
      if (field.type === "select" && field.options?.[0]) {
        selectDefaults[field.key] = field.options[0];
      }
    }
    return {
      ...selectDefaults,
      ...rememberedDefaults(data.account?.id),
      docDate: today,
      ...autoValues(data, initialClientId, initialCaseId),
      ...savedFields,
    };
  });
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const isOwner = !!data.office?.isOwner;
  const [finalized, setFinalized] = useState(!!saved?.finalized);
  const lockedForMe = !!saved?.finalized && !isOwner;
  // When the phone refuses both copy routes, the document text is shown
  // here pre-selected so it can still be copied by long-press.
  const [manualCopy, setManualCopy] = useState("");

  if (!template) {
    return <p className="text-lg text-[var(--danger)]">هاد النموذج ما كاينش.</p>;
  }
  const sheet = template.build(values);
  const clientCases = clientSel
    ? data.cases.filter((c) => c.clientId === Number(clientSel))
    : [];
  const selectedClient = clientSel
    ? data.clients.find((c) => c.id === Number(clientSel))
    : undefined;
  const docTitle = `${template.title}${values.fullName?.trim() ? ` - ${values.fullName.trim()}` : selectedClient ? ` - ${selectedClient.name}` : ""}`;

  const setValue = (key: string, value: string, remember?: boolean) => {
    setManualCopy("");
    setValues((prev) => ({ ...prev, [key]: value }));
    if (remember) {
      try {
        const defaults = rememberedDefaults(data.account?.id);
        defaults[key] = value;
        localStorage.setItem(defaultsKey(data.account?.id), JSON.stringify(defaults));
      } catch {
        /* storage unavailable */
      }
    }
  };

  const pickClient = (value: string) => {
    setClientSel(value);
    setCaseSel("");
    if (value) {
      setValues((prev) => ({ ...prev, ...autoValues(data, Number(value), null) }));
    }
  };
  const pickCase = (value: string) => {
    setCaseSel(value);
    if (value) {
      setValues((prev) => ({
        ...prev,
        ...autoValues(data, clientSel ? Number(clientSel) : null, Number(value)),
      }));
    }
  };

  const save = useMutation({
    mutationFn: () =>
      api.saveFilledDocument({
        id: currentSavedId,
        clientId: clientSel ? Number(clientSel) : null,
        caseId: caseSel ? Number(caseSel) : null,
        templateKey: template.key,
        title: docTitle,
        fieldsJson: JSON.stringify(values),
        ...(isOwner ? { finalized } : {}),
        token,
      }),
    onSuccess: (r) => {
      setCurrentSavedId(r.id);
      setErr("");
      setNotice("تحفظات الوثيقة عند الموكّل. غادي تلقاها في قسم الوثائق باش تعاود تطبعها بلا ما تكتب من جديد.");
      invalidate();
    },
    onError: (e) => setErr(e.message),
  });

  const printSheet = async () => {
    setErr("");
    try {
      const msg = await reviewedPrintHtml(
        `${docTitle}.html`,
        sheetToPrintHtml(sheet, docTitle),
      );
      setNotice(msg);
    } catch {
      setErr("ما قدرناش نصايبو ورقة الطبع، عاود المحاولة");
    }
  };

  const copyText = async () => {
    const text = sheetToText(sheet);
    setErr("");
    setNotice("");
    const approved = await reviewedExportText(docTitle, text, () => undefined);
    if (!approved) return;
    if (copyViaSelection(text)) {
      setManualCopy("");
      setNotice("تنسخ نص الوثيقة. لصقو فين بغيتي.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setManualCopy("");
      setNotice("تنسخ نص الوثيقة. لصقو فين بغيتي.");
    } catch {
      // Last resort: show the text selected, ready for a long-press copy,
      // instead of leaving a dead-end error.
      setManualCopy(text);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-base font-semibold text-[var(--text)]">
        {template.guide}
      </p>
      {lockedForMe && (
        <p className="rounded-2xl bg-[var(--ok-bg)] px-4 py-3 text-base font-bold text-[var(--ok)]">
          هاد الوثيقة واجدة ومسدودة من مول المكتب: تقدر تطبعها، ولكن ما تقدرش تبدلها ولا تحيدها.
        </p>
      )}
      {isOwner && (
        <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border-2 border-[var(--border)] bg-[var(--surface)] px-4 text-lg font-bold text-[var(--text)]">
          <input
            type="checkbox"
            aria-label="وثيقة واجدة"
            className="h-7 w-7 shrink-0 accent-[var(--accent)]"
            checked={finalized}
            onChange={(e) => setFinalized(e.target.checked)}
          />
          وثيقة واجدة (الكاتب ما يبدلها ما يمسحها)
        </label>
      )}

      <div className="flex flex-col gap-4 rounded-2xl bg-[var(--brass-bg)] p-4">
        <p className="text-lg font-bold text-[var(--text)]">
          اختار الموكّل والقضية، وكلشي غادي يعمر بوحدو
        </p>
        <Field label="الموكّل">
          <select aria-label="الموكّل ديال الوثيقة" className={inputCls} value={clientSel} onChange={(e) => pickClient(e.target.value)}>
            <option value="">بلا موكّل (عمر بيدك)</option>
            {data.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        {clientSel && (
          <Field label="القضية">
            <select aria-label="القضية ديال الوثيقة" className={inputCls} value={caseSel} onChange={(e) => pickCase(e.target.value)}>
              <option value="">بلا قضية محددة</option>
              {clientCases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.subject}
                  {c.caseNumber ? ` · ${c.caseNumber}` : ""}
                </option>
              ))}
            </select>
          </Field>
        )}
        {selectedClient && (
          <p className="text-base text-[var(--dim)]">
            بيانات {selectedClient.name} تعمرات من الملف ديالو: الاسم والاسم العائلي
            {selectedClient.cin ? "، بطاقة التعريف" : ""}
            {selectedClient.address ? "، العنوان" : ""}. إلا نقصات شي حاجة، عمرها هنا وغادي تبقى
            في الوثيقة المحفوظة.
          </p>
        )}
      </div>

      {template.fields.map((field) => (
        <Field key={field.key} label={field.label}>
          {field.key === "court" ? (
            <CourtPicker
              ariaLabel={field.label}
              value={values[field.key] ?? ""}
              onChange={(court) => setValue(field.key, court, field.remember)}
            />
          ) : field.type === "textarea" ? (
            <textarea
              aria-label={field.label}
              className={inputCls}
              rows={field.rows ?? 3}
              placeholder={field.placeholder}
              value={values[field.key] ?? ""}
              onChange={(e) => setValue(field.key, e.target.value, field.remember)}
            />
          ) : field.type === "select" ? (
            <select
              aria-label={field.label}
              className={inputCls}
              value={values[field.key] ?? field.options?.[0] ?? ""}
              onChange={(e) => setValue(field.key, e.target.value, field.remember)}
            >
              {(field.options ?? []).map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : field.type === "date" ? (
            <input
              aria-label={field.label}
              type="date"
              className={inputCls}
              value={values[field.key] ?? ""}
              onChange={(e) => setValue(field.key, e.target.value, field.remember)}
            />
          ) : (
            <input
              aria-label={field.label}
              className={inputCls}
              placeholder={field.placeholder}
              value={values[field.key] ?? ""}
              onChange={(e) => setValue(field.key, e.target.value, field.remember)}
            />
          )}
        </Field>
      ))}

      <div>
        <h3 className="mb-2 text-xl font-bold text-[var(--text)]">الورقة واجدة</h3>
        <SheetPreview sheet={sheet} />
      </div>

      <FormError msg={err} />
      {notice && (
        <p role="status" className="rounded-xl bg-[var(--ok-bg)] px-4 py-3 text-base font-semibold text-[var(--ok)]">
          {notice}
        </p>
      )}
      {manualCopy && (
        <div className="flex flex-col gap-3 rounded-2xl bg-[var(--brass-bg)] p-4">
          <p role="status" className="text-base font-semibold text-[var(--text)]">
            الهاتف ما خلاناش ننسخو بوحدنا، ولكن النص واجد هنا ومحدد كامل:
            برك عليه مطول واختار «نسخ»، ومن بعد لصقو فين بغيتي.
          </p>
          <textarea
            aria-label="نص الوثيقة واجد للنسخ بالبرك المطول"
            className={inputCls}
            rows={8}
            readOnly
            autoFocus
            value={manualCopy}
            onFocus={(e) => e.currentTarget.setSelectionRange(0, e.currentTarget.value.length)}
          />
          <button type="button" className={ghostBtn} onClick={() => setManualCopy("")}>
            ساليت، سد هاد النص
          </button>
        </div>
      )}
      <button type="button" className={primaryBtn} onClick={printSheet}>
        <Icon d={I.printer} /> طبع / صيفط الورقة للطبع
      </button>
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          className={ghostBtn}
          disabled={save.isPending || lockedForMe}
          onClick={() => save.mutate()}
        >
          <Icon d={I.check} size={20} /> {lockedForMe ? "مسدودة (واجدة)" : currentSavedId ? "حفظ التعديل" : "حفظ عند الموكّل"}
        </button>
        <button type="button" className={ghostBtn} onClick={copyText}>
          نسخ النص
        </button>
      </div>
      <button type="button" className={ghostBtn} onClick={onClose}>
        سد
      </button>
    </div>
  );
}

/* ---------- template library: search + categories ---------- */
function normalizeSearch(s: string): string {
  return s
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .trim()
    .toLowerCase();
}
function templateMatches(t: DocTemplate, query: string): boolean {
  if (!query) return true;
  const haystack = normalizeSearch(
    `${t.title} ${t.hint} ${t.keywords} ${categoryLabel(t.category)}`,
  );
  return normalizeSearch(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

function TemplateCard({
  template,
  onPick,
}: {
  template: DocTemplate;
  onPick: (templateKey: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(template.key)}
      aria-label={`عمر نموذج: ${template.title}`}
      className="flex w-full items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-start"
    >
      <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[var(--brass-bg)] text-[var(--brass)]">
        <Icon d={I.file} size={28} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-lg font-bold text-[var(--text)]">{template.title}</span>
        <span className="block text-base text-[var(--dim)]">{template.hint}</span>
      </span>
      <Icon d={I.chevL} size={22} />
    </button>
  );
}

function CategoryChips({
  active,
  onChange,
  counts,
}: {
  active: TemplateCategory | "all";
  onChange: (c: TemplateCategory | "all") => void;
  counts: Record<string, number>;
}) {
  const chips: { key: TemplateCategory | "all"; label: string }[] = [
    { key: "all", label: "الكل" },
    ...TEMPLATE_CATEGORIES,
  ];
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="تصنيفات النماذج">
      {chips.map((chip) => {
        const selected = active === chip.key;
        return (
          <button
            key={chip.key}
            type="button"
            aria-pressed={selected}
            aria-label={`تصنيف: ${chip.label}`}
            onClick={() => onChange(chip.key)}
            className={`min-h-11 rounded-full border px-4 text-base font-bold ${
              selected
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {chip.label} · {counts[chip.key] ?? 0}
          </button>
        );
      })}
    </div>
  );
}

/** Templates grouped under their category headings. */
function TemplateGroups({
  templates,
  onPick,
  columns,
}: {
  templates: DocTemplate[];
  onPick: (templateKey: string) => void;
  columns?: boolean;
}) {
  if (templates.length === 0) {
    return (
      <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
        ما لقينا حتى نموذج بهاد القلب. جرب كلمة أخرى، بحال: حجز، نفقة، سكنى، كراء…
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {TEMPLATE_CATEGORIES.map((cat) => {
        const group = templates.filter((t) => t.category === cat.key);
        if (group.length === 0) return null;
        return (
          <section key={cat.key} aria-label={cat.label}>
            <h3 className="mb-2 flex items-center gap-2 text-lg font-bold text-[var(--brass)]">
              {cat.label}
              <span className="rounded-full bg-[var(--brass-bg)] px-2 py-0.5 text-sm">
                {group.length}
              </span>
            </h3>
            <div className={columns ? "grid grid-cols-1 gap-3 sm:grid-cols-2" : "flex flex-col gap-3"}>
              {group.map((t) => (
                <TemplateCard key={t.key} template={t} onPick={onPick} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function TemplatePickerList({
  onPick,
}: {
  onPick: (templateKey: string) => void;
}) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<TemplateCategory | "all">("all");
  const counts: Record<string, number> = { all: TEMPLATES.length };
  for (const c of TEMPLATE_CATEGORIES) {
    counts[c.key] = TEMPLATES.filter((t) => t.category === c.key).length;
  }
  const shown = TEMPLATES.filter(
    (t) => (cat === "all" || t.category === cat) && templateMatches(t, q.trim()),
  );
  return (
    <div className="flex flex-col gap-4">
      <p className="text-base font-semibold text-[var(--dim)]">
        {TEMPLATES.length} نموذج واجد ديال المحكمة والإدارات. اختار النموذج، ومن بعد اختار
        الموكّل وغادي يعمر بوحدو بالبيانات ديالو.
      </p>
      <div className="relative">
        <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[var(--dim)]">
          <Icon d={I.search} size={22} />
        </span>
        <input
          aria-label="قلب في النماذج"
          className={`${inputCls} pr-12`}
          placeholder="قلب: حجز، نفقة، شهادة، كراء، استئناف…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <CategoryChips active={cat} onChange={setCat} counts={counts} />
      <TemplateGroups templates={shown} onPick={onPick} />
    </div>
  );
}


function FirstTimeIntro({ id, children }: { id: string; children: ReactNode }) {
  const key = `dalil-intro-${id}`;
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(key) !== "seen"; } catch { return true; } });
  const close = () => { setOpen(false); try { if (!demoActive()) localStorage.setItem(key, "seen"); } catch {} };
  if (!open) return (
    <button type="button" onClick={() => setOpen(true)} className="mt-2 text-base font-bold text-[var(--brass)]">شنو هاد الصفحة؟</button>
  );
  return (
    <div className="mt-2 rounded-2xl bg-[var(--brass-bg)] px-4 py-3">
      <p className="text-lg text-[var(--text)]">{children}</p>
      <button type="button" onClick={close} className="mt-2 min-h-11 rounded-full bg-[var(--surface)] px-4 text-base font-bold text-[var(--brass)]">فهمت، خبي الشرح</button>
    </div>
  );
}

/* ---------- أرشيف الموكّلين ----------
   الوثائق المصورة/PDF محفوظة عند صاحبها ومصنفة بالنوع وسنة الأرشيف
   والملف المرتبط. هي نفس files، وكتبان هنا وفي صفحة الموكّل فقط،
   ماشي مضوبلة في صفحة الوثائق. */
function normalizeArchiveSearch(v: string): string {
  return v
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .toLowerCase()
    .trim();
}

function ArchiveView({ vp }: { vp: VP }) {
  const { clientById, caseById } = maps(vp.data);
  const [q, setQ] = useState("");
  const [clientFilter, setClientFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [yearFilter, setYearFilter] = useState("");
  const [caseTypeFilter, setCaseTypeFilter] = useState("");
  const isOwner = !!vp.data.office?.isOwner;
  /* «أرشيف مستف بنوع القضية» (2.3): الجنحي بوحدو، الأسرة بوحدها…
     نوع قضية الوثيقة كيجي من الملف المرتبطة بيه؛ الوثيقة بلا ملف
     (caseId خاوي ولا الملف تحذف) ما عندها حتى نوع، كتبان في «الكل»
     وفي قسم «بلا ملف» فقط، وما كتضيعش. */
  const caseTypeOf = (f: ClientFile): string | null => {
    const caseRow = f.caseId ? caseById.get(f.caseId) : undefined;
    if (!caseRow) return null;
    return CASE_TYPES.includes(caseRow.caseType) ? caseRow.caseType : "أخرى";
  };
  const years = [...new Set(vp.data.files.map((f) => f.archiveYear))].sort((a, b) => b - a);
  const categories = [...new Set([...FILE_CATEGORIES, ...vp.data.files.map((f) => f.category)])];
  const clientsWithFiles = vp.data.clients.filter((c) =>
    vp.data.files.some((f) => f.clientId === c.id),
  );
  const tokens = normalizeArchiveSearch(q).split(/\s+/).filter(Boolean);
  const results = vp.data.files
    .filter((f) => !caseTypeFilter || caseTypeOf(f) === caseTypeFilter)
    .filter((f) => !clientFilter || f.clientId === Number(clientFilter))
    .filter((f) => !categoryFilter || f.category === categoryFilter)
    .filter((f) => !yearFilter || f.archiveYear === Number(yearFilter))
    .filter((f) => {
      if (tokens.length === 0) return true;
      const client = clientById.get(f.clientId);
      const caseRow = f.caseId ? caseById.get(f.caseId) : undefined;
      const hay = normalizeArchiveSearch([
        client?.name ?? "", client?.phone ?? "", client?.cin ?? "",
        caseRow?.subject ?? "", caseRow ? fullCaseNumber(caseRow) : "",
        caseRow?.court ?? "", caseRow?.opponent ?? "", caseRow?.caseType ?? "",
        f.title, f.category, f.notes, f.fileName,
        String(f.archiveYear), fmtFileDate.format(new Date(f.createdAt)),
        f.uploadedByName,
      ].join(" "));
      return tokens.every((t) => hay.includes(t));
    })
    .sort((a, b) => b.archiveYear - a.archiveYear || b.createdAt - a.createdAt || b.id - a.id);
  const groupByClient = (subset: ClientFile[]) =>
    clientsWithFiles
      .map((client) => ({
        client,
        files: subset.filter((f) => f.clientId === client.id),
        total: vp.data.files.filter((f) => f.clientId === client.id).length,
      }))
      .filter((g) => g.files.length > 0);
  const grouped = groupByClient(results);
  /* ملي مختار «الكل» وبلا بحث/تصفية أخرى: الأرشيف مستف تحت عناوين
     نوع القضية بترتيب CASE_TYPES، و«بلا ملف» في الآخر. ملي كاين بحث
     بالاسم ولا تصفية (بما فيها قسم نوع القضية)، لائحة وحدة عادية،
     والقسم المختار كيبقى خدام مع البحث: كتمشي للجنحي نيشان وكتكتب
     السمية، وكيطلع ليك غير من الجنحي. */
  const isFiltering = !!(q || clientFilter || categoryFilter || yearFilter || caseTypeFilter);
  const typeSections = isFiltering
    ? []
    : [...CASE_TYPES, "بلا ملف"]
        .map((label) => {
          const files = results.filter((f) =>
            label === "بلا ملف" ? caseTypeOf(f) === null : caseTypeOf(f) === label,
          );
          return { label, files, groups: groupByClient(files) };
        })
        .filter((sec) => sec.files.length > 0);
  const caseTypeCounts: Record<string, number> = { "": vp.data.files.length };
  for (const t of CASE_TYPES) {
    caseTypeCounts[t] = vp.data.files.filter((f) => caseTypeOf(f) === t).length;
  }

  const renderClientGroup = ({ client, files, total }: ReturnType<typeof groupByClient>[number]) => (
          <section key={client.id} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => vp.openClient(client.id)}
                aria-label={`أرشيف ${client.name} وبياناته`}
                className="min-w-0 text-start"
              >
                <span className="block truncate text-xl font-bold text-[var(--text)]">{client.name}</span>
                <span className="block text-base text-[var(--dim)]">
                  {files.length} من {total} وثيقة في أرشيفو
                </span>
              </button>
              <Badge tone="brass">{total}</Badge>
            </div>
            <div className="mt-3 flex flex-col gap-3">
              {files.map((file) => {
                const caseRow = file.caseId ? caseById.get(file.caseId) : undefined;
                return (
                  <article key={file.id} className="flex gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] p-3">
                    <button
                      type="button"
                      onClick={() => vp.openFile(file, files)}
                      aria-label={`افتح وثيقة الأرشيف: ${file.title}`}
                      className="h-24 w-20 shrink-0 overflow-hidden rounded-xl bg-white"
                    >
                      {isImageFile(file) ? (
                        <img src={file.url} alt={file.title} className="h-full w-full object-cover" loading="lazy" />
                      ) : (
                        <span className="flex h-full w-full flex-col items-center justify-center gap-1 bg-[var(--danger-bg)] text-[var(--danger)]">
                          <Icon d={I.file} size={30} />
                          <span className="text-sm font-bold">PDF</span>
                        </span>
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => vp.openFile(file, files)}
                        className="block w-full text-start"
                      >
                        <span className="block truncate text-lg font-bold text-[var(--text)]">{file.title}</span>
                        <span className="mt-1 flex flex-wrap gap-1">
                          <Badge tone="brass">{file.category}</Badge>
                          {caseRow && <Badge tone="brass">{caseTypeOf(file)}</Badge>}
                          <Badge tone="dim">{file.archiveYear}</Badge>
                          {caseRow && <Badge tone="dim">{fullCaseNumber(caseRow) || caseRow.subject}</Badge>}
                        </span>
                        <span className="mt-1 block text-base text-[var(--dim)]">
                          {[
                            caseRow ? `الملف: ${caseRow.subject}` : "وثيقة عامة ديال الموكّل",
                            `تزادت: ${fmtFileDate.format(new Date(file.createdAt))}`,
                            file.uploadedByName ? `زادها: ${file.uploadedByName}` : "",
                          ].filter(Boolean).join(" · ")}
                        </span>
                        {file.notes && (
                          <span className="mt-1 block text-base text-[var(--text)]">{file.notes}</span>
                        )}
                      </button>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" className={ghostBtn} onClick={() => vp.openFile(file, files)}>
                          افتح
                        </button>
                        <a href={file.url} download={file.fileName || file.title} className={ghostBtn} aria-label={`نزل وثيقة الأرشيف: ${file.title}`}>
                          <Icon d={I.download} size={18} /> نزل
                        </a>
                        {isImageFile(file) ? (
                          <CombinedPrintButton
                            title={`أرشيف ${client.name} - ${file.title}`}
                            subtitle={`${file.category} · ${file.archiveYear}`}
                            files={[file]}
                            label="طبع"
                          />
                        ) : (
                          <button type="button" className={ghostBtn} onClick={() => printPdf(file)}>
                            <Icon d={I.printer} size={18} /> افتح للطبع
                          </button>
                        )}
                        {vp.arrange && (
                          <button
                            type="button"
                            className={ghostBtn}
                            onClick={() => vp.setSheet({ kind: "fileEdit", file })}
                          >
                            <Icon d={I.edit} size={18} /> عدل التصنيف
                          </button>
                        )}
                        {vp.arrange && isOwner && (
                          <button
                            type="button"
                            className="flex min-h-12 items-center justify-center gap-2 rounded-full bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
                            onClick={() =>
                              vp.confirmDelete(`تحيد وثيقة الأرشيف «${file.title}» ديال ${client.name}؟`, () =>
                                api.deleteClientFile({ token: vp.token, id: file.id }),
                              )
                            }
                          >
                            <Icon d={I.trash} size={18} /> حيد
                          </button>
                        )}
                      </div>
                      {vp.arrange && !isOwner && (
                        <p className="mt-1 text-sm text-[var(--dim)]">حذف وثائق الأرشيف غير لمول المكتب.</p>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <CombinedPrintButton
                title={`أرشيف ${client.name}`}
                subtitle={`${files.length} وثيقة`}
                files={files}
                label="أوراق الأرشيف للطبع"
              />
              {vp.arrange && (
                <button
                  type="button"
                  className={ghostBtn}
                  onClick={() => vp.setSheet({ kind: "upload", clientId: client.id })}
                >
                  <Icon d={I.camera} size={20} /> زيد وثيقة لأرشيفو
                </button>
              )}
            </div>
          </section>
  );

  const printPdf = (file: ClientFile) => reviewedPrintUploadedPdf(file);

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-3xl font-bold text-[var(--text)]">أرشيف الموكّلين</h1>
        {vp.arrange && (
          <AddButton label="زيد وثيقة" onClick={() => vp.setSheet({ kind: "upload" })} />
        )}
      </div>
      <ViewModeNotice vp={vp} />
      <FirstTimeIntro id="archive">وثائق كل موكّل محفوظة ومستفة بنوع القضية: الجنحي بوحدو، الأسرة بوحدها، التجاري بوحدو… اختار القسم من الفوق وقلب بالاسم داخلو، ولا قلب بالاسم ولا رقم الملف ولا السنة وغادي تلقاها في ثواني.</FirstTimeIntro>

      <div className="mt-4 grid grid-cols-3 gap-3 text-center">
        <div className="dalil-navy-card rounded-3xl px-2 py-4">
          <p className="text-3xl font-bold">{vp.data.files.length}</p>
          <p className="text-base font-semibold">وثيقة في الأرشيف</p>
        </div>
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-2 py-4">
          <p className="text-3xl font-bold text-[var(--text)]">{clientsWithFiles.length}</p>
          <p className="text-base font-semibold text-[var(--dim)]">موكّل عندو أرشيف</p>
        </div>
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-2 py-4">
          <p className="text-2xl font-bold text-[var(--text)]" dir="ltr">
            {years.length ? `${years[years.length - 1]}–${years[0]}` : "—"}
          </p>
          <p className="text-base font-semibold text-[var(--dim)]">سنوات الأرشيف</p>
        </div>
      </div>

      <div className="relative mt-4">
        <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[var(--dim)]">
          <Icon d={I.search} size={22} />
        </span>
        <input
          aria-label="قلب في أرشيف الموكّلين"
          className={`${inputCls} pr-12`}
          placeholder="قلب بالاسم ولا السنة…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>

      <div className="mt-4" role="group" aria-label="أقسام الأرشيف بنوع القضية">
        <p className="mb-2 text-base font-bold text-[var(--text)]">نوع القضية</p>
        <div className="flex flex-wrap gap-2">
          {["", ...CASE_TYPES].map((t) => {
            const active = caseTypeFilter === t;
            return (
              <button
                key={t || "all"}
                type="button"
                aria-pressed={active}
                aria-label={t ? `أرشيف ${t} بوحدو` : "الأرشيف كامل، كل أنواع القضايا"}
                onClick={() => setCaseTypeFilter(t)}
                className={`min-h-11 rounded-full px-4 text-base font-bold ${
                  active
                    ? "bg-[var(--brass)] text-white"
                    : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                }`}
              >
                {t || "الكل"} ({caseTypeCounts[t] ?? 0})
              </button>
            );
          })}
        </div>
        {caseTypeFilter && (
          <p className="mt-2 text-base text-[var(--dim)]">
            راك في قسم «{caseTypeFilter}» بوحدو: قلب بالاسم هنا وغادي يطلع ليك غير من {caseTypeFilter}.
          </p>
        )}
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="الموكّل">
          <select aria-label="تصفية الأرشيف بالموكّل" className={inputCls} value={clientFilter} onChange={(e) => setClientFilter(e.target.value)}>
            <option value="">كل الموكّلين</option>
            {clientsWithFiles.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </Field>
        <Field label="نوع الوثيقة">
          <select aria-label="تصفية الأرشيف بنوع الوثيقة" className={inputCls} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="">كل الأنواع</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="سنة الأرشيف">
          <select aria-label="تصفية الأرشيف بالسنة" className={inputCls} value={yearFilter} onChange={(e) => setYearFilter(e.target.value)}>
            <option value="">كل السنوات</option>
            {years.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </Field>
      </div>

      <SectionTitle>
        {caseTypeFilter
          ? `أرشيف ${caseTypeFilter} (${results.length})`
          : isFiltering
            ? `نتائج البحث (${results.length})`
            : `الأرشيف كامل مستف بنوع القضية (${results.length})`}
      </SectionTitle>

      {vp.data.files.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-6 text-center text-lg text-[var(--dim)]">
          الأرشيف خاوي حتى دابا.
          {vp.arrange ? " صور أول وثيقة وغادي تتصنف عند صاحبها بالنوع والسنة." : ""}
        </p>
      ) : results.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-6 text-center text-lg text-[var(--dim)]">
          ما لقينا حتى وثيقة بهاد البحث. جرب غير الاسم، ولا غير السنة، ولا نقص كلمة.
        </p>
      ) :         typeSections.length > 0 ? (
          <div className="flex flex-col gap-8">
            {typeSections.map((sec) => (
              <div key={sec.label}>
                <h2 className="text-2xl font-bold text-[var(--text)]">
                  {sec.label === "بلا ملف" ? "بلا ملف" : `أرشيف ${sec.label}`} ({sec.files.length})
                </h2>
                <div className="mt-3 flex flex-col gap-5">{sec.groups.map(renderClientGroup)}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-5">{grouped.map(renderClientGroup)}</div>
        )}
    </div>
  );
}

/* ---------- الوثائق الإدارية: النماذج والمعمرة المحفوظة فقط ----------
   الوثائق المصورة ما كتبانش هنا، بلاصتها الأرشيف وصفحة الموكّل،
   باش ما تتضوبلش. */
function DocumentsView({ vp }: { vp: VP }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<TemplateCategory | "all">("all");
  const query = q.trim();
  const saved = [...vp.data.savedDocuments]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((d) => !query || d.title.includes(query));
  const templates = TEMPLATES.filter(
    (t) => (cat === "all" || t.category === cat) && templateMatches(t, query),
  );
  const counts: Record<string, number> = { all: TEMPLATES.length };
  for (const c of TEMPLATE_CATEGORIES) {
    counts[c.key] = TEMPLATES.filter((t) => t.category === c.key).length;
  }

  return (
    <div>
      <h1 className="text-3xl font-bold text-[var(--text)]">الوثائق الإدارية</h1>
      <ViewModeNotice vp={vp} />
      <FirstTimeIntro id="docs">{TEMPLATES.length} نموذج مساعد على الصياغة، ماشي وثائق رسمية صادرة عن المحكمة ولا الإدارة. قلب على الورقة، اختار الموكّل وغادي تعمر ببياناتو، وراجعها مزيان قبل التوقيع ولا الإيداع؛ المسؤولية على المستعمل. آخر تحديث للنماذج: 29 دجنبر 2026. الوثائق المصورة بلاصتها أرشيف الموكّلين وصفحة الموكّل.</FirstTimeIntro>

      <div className="relative mt-4">
        <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[var(--dim)]">
          <Icon d={I.search} size={22} />
        </span>
        <input
          aria-label="قلب في الوثائق"
          className={`${inputCls} pr-12`}
          placeholder="قلب: حجز، نفقة، كراء…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>

      <SectionTitle>نماذج واجدة للطبع ({templates.length})</SectionTitle>
      <div className="mb-4">
        <CategoryChips active={cat} onChange={setCat} counts={counts} />
      </div>
      <TemplateGroups
        templates={templates}
        columns
        onPick={(templateKey) => vp.setSheet({ kind: "template", templateKey })}
      />

      <SectionTitle>وثائق معمرة محفوظة</SectionTitle>
      {saved.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
          مازال ما تحفظات حتى وثيقة معمرة. عمر نموذج واضغط «حفظ عند الموكّل» باش تلقاه واجد مرة
          أخرى.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {saved.map((d) => (
            <SavedDocRow key={d.id} vp={vp} doc={d} />
          ))}
        </div>
      )}
    </div>
  );
}


function FileViewer({
  vp,
  file,
  group,
  onClose,
  onNavigate,
}: {
  vp: VP;
  file: ClientFile;
  group: ClientFile[];
  onClose: () => void;
  onNavigate: (file: ClientFile) => void;
}) {
  const { clientById, caseById } = maps(vp.data);
  const client = clientById.get(file.clientId);
  const caseRow = file.caseId ? caseById.get(file.caseId) : undefined;
  const index = group.findIndex((f) => f.id === file.id);
  const prev = index > 0 ? group[index - 1] : undefined;
  const next = index >= 0 && index < group.length - 1 ? group[index + 1] : undefined;
  return (
    <div
      className="fixed inset-0 z-40 overflow-y-auto bg-[var(--bg)]"
      role="dialog"
      aria-modal="true"
      aria-label={`الوثيقة: ${file.title}`}
    >
      <div className="mx-auto max-w-2xl px-4 pb-safe pt-safe">
        <div className="flex items-center justify-between gap-3 py-3">
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-12 items-center gap-2 text-lg font-bold text-[var(--brass)]"
          >
            <Icon d={I.back} size={22} /> رجع
          </button>
          {group.length > 1 && index >= 0 && (
            <p className="text-base font-bold text-[var(--dim)]">
              صفحة {index + 1} من {group.length}
            </p>
          )}
        </div>
        <h2 className="text-2xl font-bold text-[var(--text)]">{file.title}</h2>
        <p className="mt-1 text-lg text-[var(--dim)]">
          {[
            client?.name,
            caseRow?.subject,
            caseRow ? fullCaseNumber(caseRow) : "",
            file.category,
            `سنة الأرشيف ${file.archiveYear}`,
            `تزادت ${fmtFileDate.format(new Date(file.createdAt))}`,
            file.uploadedByName ? `زادها ${file.uploadedByName}` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>

        <div className="mt-4 overflow-hidden rounded-2xl border border-[var(--border)] bg-white">
          {isImageFile(file) ? (
            <img src={file.url} alt={file.title} className="w-full object-contain" />
          ) : isPdfFile(file) ? (
            <PdfViewer
              src={file.url}
              ariaLabel={`وثيقة PDF: ${file.title}`}
              labels={{
                loading: "كيتحمل الـPDF…",
                loadError: "ما قدرناش نفتحو هاد الـPDF",
                pageError: "ما قدرناش نعرضو هاد الصفحة",
                previousPage: "الصفحة اللي قبل",
                nextPage: "الصفحة الجاية",
                pageIndicator: (page, total) => `صفحة ${page} من ${total}`,
                navigationAriaLabel: "التنقل بين صفحات الـPDF",
                pageAriaLabel: (page, total) => `صفحة ${page} من ${total} من ${file.title}`,
              }}
            />
          ) : (
            <p className="p-6 text-center text-lg text-neutral-700">
              هاد النوع ما كيبانش هنا، نزلو باش تشوفو.
            </p>
          )}
        </div>
        {file.notes && <p className="mt-3 text-lg text-[var(--text)]">{file.notes}</p>}

        {(prev || next) && (
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button
              type="button"
              className={ghostBtn}
              disabled={!prev}
              onClick={() => prev && onNavigate(prev)}
            >
              الصفحة اللي قبل
            </button>
            <button
              type="button"
              className={ghostBtn}
              disabled={!next}
              onClick={() => next && onNavigate(next)}
            >
              الصفحة الجاية
            </button>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-3 pb-8">
          <a
            href={file.url}
            download={file.fileName || file.title}
            className={primaryBtn}
            aria-label={`نزل الوثيقة: ${file.title}`}
          >
            <Icon d={I.download} /> نزل الوثيقة الأصلية
          </a>
          {isImageFile(file) ? (
            <CombinedPrintButton
              title={file.title}
              subtitle={`${client?.name ?? ""} · ${file.category} · ${file.archiveYear}`}
              files={[file]}
              label="طبع الوثيقة"
            />
          ) : (
            <button
              type="button"
              className={ghostBtn}
              onClick={() => reviewedPrintUploadedPdf(file)}
            >
              <Icon d={I.printer} size={20} /> افتح الـPDF للطبع
            </button>
          )}
          {vp.arrange && (
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                className={ghostBtn}
                onClick={() => {
                  onClose();
                  vp.setSheet({ kind: "fileEdit", file });
                }}
              >
                <Icon d={I.edit} size={20} /> عدل / نقل
              </button>
              {vp.data.office?.isOwner ? (
              <button
                type="button"
                className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
                onClick={() => {
                  onClose();
                  vp.confirmDelete(`تحيد الوثيقة المصورة «${file.title}»؟`, () =>
                    api.deleteClientFile({ token: vp.token, id: file.id }),
                  );
                }}
              >
                <Icon d={I.trash} size={20} /> حيد الوثيقة
              </button>
              ) : (
                <p className="flex min-h-12 items-center justify-center rounded-2xl bg-[var(--surface-alt)] px-3 text-center text-sm font-bold text-[var(--dim)]">
                  الحذف غير لمول المكتب
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}


/* ---------- accounts: sign-in, registration, admin ---------- */
const authInputCls =
  "w-full rounded-2xl border-2 border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-lg font-semibold text-[var(--text)] outline-none focus:border-[var(--brass)]";

const professionLabel = (p: Account["profession"]) => (p === "lawyer" ? "محامي" : "كاتب");
const statusLabel = (s: Account["status"]) =>
  s === "pending" ? "كيتسنى الموافقة" : s === "active" ? "مفعل" : "موقف";

function AuthShell({
  title,
  sub,
  children,
}: {
  title: string;
  sub: string;
  children: ReactNode;
}) {
  return (
    <div dir="rtl" lang="ar" className="min-h-screen bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="#061e44" />
      <div className="dalil-auth-top relative overflow-hidden px-5 pb-16 pt-safe text-center text-white">
        <img src="/logo-baron-law.png" alt="" aria-hidden="true" draggable={false} className="dalil-brand-logo" />
        <div className="dalil-title-row relative mx-auto mt-4 w-full max-w-2xl">
          <ScalesImg className="dalil-scales-auth dalil-scales-side-start" />
          <p className="text-2xl font-extrabold">دليل المحامي والكتّاب</p>
          <ScalesImg flip className="dalil-scales-auth dalil-scales-side-end" />
        </div>
      </div>
      <main className="relative mx-auto -mt-10 flex w-full max-w-md flex-col px-5 pb-safe">
        <div className="dalil-card px-5 py-6">
          <h1 className="text-center text-3xl font-extrabold text-[var(--text)]">{title}</h1>
          <p className="mt-2 text-center text-lg text-[var(--dim)]">{sub}</p>
          {children}
        </div>
        <p className="mx-auto mt-4 max-w-md pb-4 text-center text-sm leading-relaxed text-[var(--dim)]">
          أداة مساعدة مستقلة لتنظيم المكتب، لا تمثل وزارة العدل أو المحاكم. الروابط
          الخارجية تفتح المصدر الرسمي مباشرة.
        </p>
      </main>


    </div>
  );
}

function ProfessionSelect({
  value,
  onChange,
  label,
}: {
  value: "lawyer" | "clerk";
  onChange: (v: "lawyer" | "clerk") => void;
  label: string;
}) {
  return (
    <Field label={label}>
      <select
        aria-label={label}
        className={authInputCls}
        value={value}
        onChange={(e) => onChange(e.target.value as "lawyer" | "clerk")}
      >
        <option value="clerk">كاتب محامي</option>
        <option value="lawyer">محامي</option>
      </select>
    </Field>
  );
}

function UsernameHint() {
  return (
    <p className="-mt-2 text-sm text-[var(--dim)]">
      اسم الدخول: حروف وأرقام بلا فراغات، مثال: ahmed.lawyer
    </p>
  );
}

/** دليل الاستعمال — بالعربية الفصحى الواضحة، خطوات مرقمة،
 *  مربوط من صفحة «الإعدادات». نفس محتوى نسخة PDF. */
/** المكتب والفريق: مول المكتب يزيد الأعضاء (حساب مباشر ولا رمز دعوة)،
    يحيدهم فوراً، والعضو كيشوف الفريق ويقدر يخرج. المهام كتسند من
    استمارة المهمة، وكل عضو كيشوف مهامو في «مهام اليوم». */
function TeamPage({
  data,
  token,
  onClose,
  confirmDelete,
}: {
  data: Data;
  token: string;
  onClose: () => void;
  confirmDelete: (label: string, fn: (reason: string) => Promise<unknown>, requireReason?: boolean) => void;
}) {
  const invalidate = useInvalidate();
  const office = data.office;
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [teamRole, setTeamRole] = useState<"clerk" | "assistant" | "trainee">("clerk");
  const [inviteRole, setInviteRole] = useState<"clerk" | "assistant" | "trainee">("clerk");
  const [inviteCode, setInviteCode] = useState("");
  const [totp, setTotp] = useState("");
  const [joinCode, setJoinCode] = useState("");

  const act = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => invalidate(),
    onError: (e) => setErr(e.message),
  });
  const run = (fn: () => Promise<unknown>, okMsg: string) => {
    setErr(""); setDone("");
    act.mutate(fn, { onSuccess: () => setDone(okMsg) });
  };
  const createMember = useMutation({
    mutationFn: () =>
      api.officeCreateMember({ token, name: name.trim(), username, password, teamRole }),
    onSuccess: () => {
      setDone(`تزاد ${name.trim()} للفريق. عطيه اسم الدخول «${username.trim().toLowerCase()}» وكلمة السر اللي درتي ليه، وغادي يدخل يلقى مهام المكتب وملفاتو.`);
      setName(""); setUsername(""); setPassword("");
      invalidate();
    },
    onError: (e) => setErr(e.message),
  });
  const createInvite = useMutation({
    mutationFn: () => api.officeCreateInvite({ token, teamRole: inviteRole }),
    onSuccess: (r) => {
      setInviteCode(r.code);
      setDone("تصايب رمز الدعوة. صيفطو للعضو، ملي يطلب حساب يدخلو في خانة «رمز الدعوة» ويدخل نيشان للفريق. الرمز صالح 7 أيام ولاستعمال واحد.");
      invalidate();
    },
    onError: (e) => setErr(e.message),
  });

  if (!office) return null;
  const roleSelect = (
    value: "clerk" | "assistant" | "trainee",
    onChange: (v: "clerk" | "assistant" | "trainee") => void,
    label: string,
  ) => (
    <Field label={label}>
      <select
        aria-label={label}
        className={inputCls}
        value={value}
        onChange={(e) => onChange(e.target.value as "clerk" | "assistant" | "trainee")}
      >
        <option value="clerk">كاتب</option>
        <option value="assistant">مساعد</option>
        <option value="trainee">محامي متدرب</option>
      </select>
    </Field>
  );

  return (
    <div dir="rtl" lang="ar" className="fixed inset-0 z-50 overflow-y-auto bg-[var(--bg)]" role="dialog" aria-modal="true" aria-label="المكتب والفريق">
      <div className="mx-auto max-w-2xl px-4 pb-safe pt-safe">
        <div className="flex items-center justify-between gap-3 py-3">
          <button type="button" onClick={onClose} className="flex min-h-12 items-center gap-2 text-lg font-bold text-[var(--brass)]">
            <Icon d={I.back} size={22} /> رجوع
          </button>
        </div>
        <div className="dalil-title-row relative mx-auto w-full max-w-2xl">
          <ScalesImg className="dalil-scales-header dalil-scales-side-start" />
          <p className="text-xl font-extrabold text-[var(--text)]">دليل المحامي والكتّاب</p>
          <ScalesImg flip className="dalil-scales-header dalil-scales-side-end" />
        </div>
        <h1 className="mt-3 text-center text-3xl font-bold text-[var(--text)]">المكتب والفريق</h1>
        <p className="mt-2 text-center text-lg text-[var(--dim)]">
          {office.isOwner
            ? "انت مول المكتب: زيد الفريق ديالك، أسند المهام لكل واحد، وتابع شنو سالا بلا ما تعيط ليهم."
            : `انت ${TEAM_ROLE_LABEL[office.myRole]} في مكتب ${office.ownerName}: كتشوف مهامك وملفات المكتب، وملي تسالي مهمة علمها وكتب شنو درتي.`}
        </p>

        <FormError msg={err} />
        {done && (
          <p role="status" className="mt-3 rounded-2xl bg-[var(--ok-bg)] px-4 py-3 text-base font-semibold text-[var(--ok)]">{done}</p>
        )}

        <section className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="text-xl font-bold text-[var(--text)]">أعضاء الفريق ({office.members.length})</h2>
          <div className="mt-3 flex flex-col gap-3">
            {office.members.map((m) => (
              <div key={m.id} className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-lg font-bold text-[var(--text)]">
                      {m.name}
                      {data.account?.id === m.id ? " (انت)" : ""}
                    </p>
                    <p className="text-base text-[var(--dim)]" dir="ltr">{m.username}</p>
                  </div>
                  <Badge tone={m.isOwner ? "brass" : "dim"}>{TEAM_ROLE_LABEL[m.teamRole]}</Badge>
                </div>
                {office.isOwner && !m.isOwner && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`صفة ${m.name}`}
                      className="min-h-11 rounded-xl border-2 border-[var(--border)] bg-[var(--surface)] px-3 text-base font-bold text-[var(--text)]"
                      value={m.teamRole}
                      onChange={(e) =>
                        run(
                          () => api.officeSetMemberRole({ token, memberId: m.id, teamRole: e.target.value }),
                          `تبدلات صفة ${m.name}.`,
                        )
                      }
                    >
                      <option value="clerk">كاتب</option>
                      <option value="assistant">مساعد</option>
                      <option value="trainee">محامي متدرب</option>
                    </select>
                    <button
                      type="button"
                      className="flex min-h-11 items-center gap-1 px-2 text-base font-bold text-[var(--danger)]"
                      onClick={() =>
                        confirmDelete(
                          `تحيد ${m.name} من الفريق؟ غادي تنقطع صلتو بالمكتب فوراً وما يبقى يشوف حتى حاجة منو.`,
                          () => api.officeRemoveMember({ token, memberId: m.id }),
                        )
                      }
                    >
                      <Icon d={I.trash} size={18} /> حيد من الفريق
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          {!office.isOwner && (
            <button
              type="button"
              className="mt-4 flex min-h-12 items-center gap-2 text-base font-bold text-[var(--danger)]"
              onClick={() =>
                confirmDelete(
                  "تخرج من فريق هاد المكتب؟ غادي ترجع لحسابك وخدمتك الشخصية.",
                  () => api.officeLeave({ token }),
                )
              }
            >
              <Icon d={I.x} size={20} /> اخرج من الفريق
            </button>
          )}
        </section>

        {office.isOwner && (
          <>
            <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
              <h2 className="text-xl font-bold text-[var(--text)]">زيد عضو بحسابو</h2>
              <p className="mt-1 text-base text-[var(--dim)]">
                صايب ليه حساب بسميتو وكلمة سر ديالو، وغادي يدخل يلقى المكتب: المهام والملفات والموكّلين.
              </p>
              <form
                className="mt-4 flex flex-col gap-4"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  if (!name.trim()) return setErr("خاص الاسم والاسم العائلي");
                  if (username.trim().length < 3) return setErr("اسم الدخول خاصو يكون 3 ديال الحروف ولا الأرقام على الأقل");
                  if (password.length < 8 || !/[A-Za-z\u0600-\u06FF]/.test(password) || !/\d/.test(password)) return setErr("كلمة السر خاصها تكون قوية: 8 على الأقل، فيهم حرف ورقم");
                  setErr(""); setDone("");
                  createMember.mutate();
                }}
              >
                <Field label="الاسم والاسم العائلي *">
                  <input aria-label="اسم العضو" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: يوسف الكاتب" />
                </Field>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label="اسم الدخول *">
                    <input aria-label="اسم دخول العضو" dir="ltr" className={`${inputCls} text-left`} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="youssef.clerk" />
                  </Field>
                  <Field label="كلمة السر *">
                    <input aria-label="كلمة سر العضو" type="password" dir="ltr" className={`${inputCls} text-left`} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••" />
                  </Field>
                </div>
                <UsernameHint />
                {roleSelect(teamRole, setTeamRole, "صفة العضو")}
                <button type="submit" className={primaryBtn} disabled={createMember.isPending}>
                  <Icon d={I.plus} /> زيد العضو للفريق
                </button>
              </form>
            </section>

            <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
              <h2 className="text-xl font-bold text-[var(--text)]">ولا صيفط ليه رمز دعوة</h2>
              <p className="mt-1 text-base text-[var(--dim)]">
                العضو كيطلب حساب بنفسو ويدخل الرمز، وكيدخل نيشان للفريق بلا انتظار موافقة.
              </p>
              <div className="mt-4 flex flex-col gap-4">
                {roleSelect(inviteRole, setInviteRole, "صفة العضو المدعو")}
                <button
                  type="button"
                  className={primaryBtn}
                  disabled={createInvite.isPending}
                  onClick={() => { setErr(""); setDone(""); createInvite.mutate(); }}
                >
                  <Icon d={I.plus} /> صايب رمز دعوة
                </button>
                {inviteCode && (
                  <p className="rounded-2xl bg-[var(--brass-bg)] px-4 py-4 text-center text-2xl font-extrabold tracking-wider text-[var(--text)]" dir="ltr">
                    {inviteCode}
                  </p>
                )}
              </div>
            </section>
          </>
        )}

        {office.isOwner && office.members.length === 1 && (
          <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <h2 className="text-xl font-bold text-[var(--text)]">عندك رمز دعوة من مكتب آخر؟</h2>
            <p className="mt-1 text-base text-[var(--dim)]">
              دخلو هنا وغادي تولي عضو في فريق داك المكتب، وخدمتك الشخصية كتبقى محفوظة عندك.
            </p>
            <form
              className="mt-4 flex flex-col gap-4"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                if (!joinCode.trim()) return setErr("دخل رمز الدعوة");
                run(() => api.officeJoin({ token, inviteCode: joinCode.trim() }), "دخلتي لفريق المكتب.");
              }}
            >
              <Field label="رمز الدعوة">
                <input aria-label="رمز الدعوة" dir="ltr" className={`${inputCls} text-left`} value={joinCode} onChange={(e) => setJoinCode(e.target.value)} placeholder="DALIL-XXXXXX-XXXXXX" />
              </Field>
              <button type="submit" className={primaryBtn} disabled={act.isPending}>
                ادخل للفريق
              </button>
            </form>
          </section>
        )}
        <div className="pb-12" />
      </div>
    </div>
  );
}

function GuidePage({ onClose }: { onClose: () => void }) {
  const sections: { title: string; steps: string[] }[] = [
  {
    "title": "١. طلب حساب وتسجيل الدخول",
    "steps": [
      "افتح التطبيق، ثم اضغط «اطلب حسابًا».",
      "املأ الاسم الكامل واسم الدخول وكلمة السر، واختر المهنة: محامٍ أو كاتب محامٍ.",
      "وافق على شروط الاستعمال وحماية البيانات، ثم أرسل الطلب.",
      "ينتظر الحساب موافقة المدير؛ فلا يمكن الدخول قبل التفعيل.",
      "بعد التفعيل، سجّل الدخول باسم الدخول وكلمة السر. يبقى الحساب مفتوحًا حتى تضغط «خروج» من صفحة «الإعدادات».",
      "الشهر الأول مجاني ابتداءً من تفعيل الحساب، ثم يكون الاستعمال بالاشتراك الشهري المتفق عليه مع المدير."
    ]
  },
  {
    "title": "٢. إضافة موكّل",
    "steps": [
      "ادخل إلى تبويب «الموكّلين»، ثم اضغط زر الإضافة.",
      "أدخل اسم الموكّل واسمه العائلي ورقم هاتفه، ويمكن إضافة رقم بطاقة التعريف الوطنية والعنوان عند الحاجة.",
      "احفظ. يظهر الموكّل في القائمة، ويمكن فتح صفحته لرؤية ملفاته ووثائقه.",
      "يمكن تعديل بيانات الموكّل أو حذفها من صفحته في أي وقت."
    ]
  },
  {
    "title": "٣. إضافة ملف برقم الملف الكامل",
    "steps": [
      "ادخل إلى تبويب «الملفات»، ثم اضغط «أضف ملفًا».",
      "اختر الموكّل، أو أنشئ موكّلًا جديدًا أثناء إضافة الملف.",
      "أدخل موضوع القضية والخصم ونوع الملف والمحكمة والحالة.",
      "أدخل رقم الملف الكامل كما هو في المحكمة، بصيغة: الرقم التسلسلي / الرمز / السنة، مثال: 125 / 1201 / 2026.",
      "أضف تاريخ أول جلسة إن كان معروفًا، ثم احفظ.",
      "رقم الملف الكامل مهم: به يملأ التطبيق خانات البحث في بوابة محاكم تلقائيًا."
    ]
  },
  {
    "title": "٤. تتبع ملفات القضايا من الصفحة الرئيسية",
    "steps": [
      "في الصفحة الرئيسية «اليوم» توجد بطاقة ذهبية باسم «تتبع ملفات القضايا».",
      "اضغطها فتفتح صفحة تتبع ملفات القضايا في الموقع الرسمي للمحكمة داخل التطبيق مباشرة.",
      "هذا الدخول للاطّلاع والبحث اليدوي فقط، ولا يُحفظ منه شيء في أي ملف.",
      "اختر المحكمة بنفسك وأدخل رمز التحقق إن ظهر؛ فالتطبيق لا يختار المحكمة ولا يتجاوز رمز التحقق."
    ]
  },
  {
    "title": "٥. جلب جديد الملف من تتبع ملفات القضايا",
    "steps": [
      "افتح الملف المطلوب من تبويب «الملفات».",
      "اضغط زر «تتبع ملفات القضايا» الموجود داخل الملف؛ يظهر بجانبه رقم الملف الكامل.",
      "تفتح صفحة تتبع ملفات القضايا في الموقع الرسمي للمحكمة داخل التطبيق وخانات رقم الملف مملوءة تلقائيًا.",
      "اختر المحكمة بنفسك، وأدخل رمز التحقق إن طُلب، ثم ابحث.",
      "عند ظهور النتيجة، يقرأ التطبيق النص المعروض ويقترح آخر إجراء وتاريخ الجلسة المقبلة.",
      "راجع الاقتراح جيدًا قبل الحفظ: لا يُحفظ أي شيء تلقائيًا.",
      "عدّل النص إن احتاج إلى تصحيح، ثم اضغط «أضف الجديد» لحفظه في الملف.",
      "إذا لم تُستخرج النتيجة تلقائيًا، يظهر النص الكامل لتُدخل الجديد يدويًا."
    ]
  },
  {
    "title": "٦. رابط الموكّل الخاص وواتساب",
    "steps": [
      "افتح الملف، ثم أنشئ «رابط الموكّل الخاص» من داخل الملف.",
      "أرسل الرابط إلى الموكّل عبر زر واتساب، أو انسخه وأرسله بالطريقة التي تناسبك.",
      "يفتح الموكّل الرابط فيرى جديد ملفه فقط: آخر إجراء وتاريخ الجلسة المقبلة وملاحظتك له.",
      "لا يرى الموكّل رقم بطاقة التعريف ولا العنوان ولا الهاتف ولا المبالغ ولا ملاحظاتك الداخلية.",
      "يمكنك في أي وقت تجديد الرابط (يبطل الرابط القديم) أو إلغاؤه نهائيًا.",
      "حدّث «جديد الملف» أولًا، ثم أرسل الرابط، ليصل الموكّلَ آخرُ جديد."
    ]
  },
  {
    "title": "٧. الوثائق والنماذج والطباعة",
    "steps": [
      "من الصفحة الرئيسية اضغط «الوثائق الإدارية والنماذج»، أو ادخل تبويب «الوثائق». هذا التبويب للنماذج والوثائق المملوءة المحفوظة فقط؛ أما الوثائق المصوّرة فمكانها «أرشيف الموكّلين» وصفحة الموكّل، حتى لا تتكرر في مكانين.",
      "ابحث عن النموذج المطلوب أو تصفّح الأصناف: المحكمة، التنفيذ، الأسرة، المقاطعة، العقود وغيرها.",
      "اختر النموذج واملأ خاناته؛ تُملأ بيانات الموكّل والملف تلقائيًا متى اخترتهما.",
      "احفظ الوثيقة المملوءة تحت اسم الموكّل للرجوع إليها لاحقًا.",
      "اطبع الوثيقة على ورق A4 أو انسخ نصها، وراجعها جيدًا قبل التوقيع أو الإيداع.",
      "تنبيه: النماذج وسائل مساعدة على الصياغة فقط، وليست وثائق رسمية صادرة عن المحكمة أو الإدارة. آخر تحديث للنماذج: 29 دجنبر 2026. راجع كل وثيقة وتحقّق من ملاءمتها للقضية وللقانون قبل التوقيع أو الإيداع، فالمسؤولية على من ملأها وأودعها. الشهادات الرسمية تصدر فقط عن الإدارات والمحاكم المختصة."
    ]
  },
  {
    "title": "٨. الجلسات والمهام والتخطيط",
    "steps": [
      "الصفحة الرئيسية «اليوم» تعرض جلسات اليوم ومهامه والوثائق الناقصة، وما هو مقبل غدًا وبعد غد.",
      "أضف جلسة من داخل الملف: التاريخ والساعة والقاعة والنتيجة بعد انعقادها.",
      "أضف مهمة من زر «أضف مهمة»: العنوان والتاريخ والساعة والمكان، ويمكن ربطها بملف.",
      "عند إتمام مهمة اضغط «انتهيت» فتُعلَّم منجزة.",
      "تبويب «التخطيط» يعرض تقويم الشهر كاملًا؛ اضغط أي يوم لرؤية جلساته ومهامه.",
      "الجلسات المقبلة المستخرجة من «جديد الملف» تظهر في الصفحة الرئيسية قبل موعدها بأسبوع.",
      "في ابليكاسيو الهاتف، التيليفون يفكّرك قبل الجلسة: تنبيه في اليوم السابق وتنبيه صباح الجلسة، وتضبط أوقاتهما من «الإعدادات» ثم «تنبيهات الجلسات» (يلزم السماح بالإشعارات).",
      "من «التخطيط»: زر «جلسات الشهر PDF» يجهّز ورقة بجلسات الشهر للطباعة أو الحفظ PDF، وزر «صيفط في واتساب» يرسلها نصًّا عبر واتساب.",
      "«انتهاء الملف»: عندما ينتهي ملف (حُكم فيه وانتهينا منه) اضغط زر «انتهاء الملف» بجانبه في قائمة الملفات أو داخل الملف، فيذهب إلى قسم «ملفات منتهية» ولا يعود يظهر في الملفات النشيطة ولا الجلسات ولا التنبيهات ولا جلسات الشهر، دون حذف أي بيانات أو وثائق أو أتعاب. ويبقى الموكّل ظاهرًا بملفاته النشيطة الأخرى؛ فإذا انتهت ملفاته كلها ظهر في قسم «موكّلين ملفاتهم منتهية». ولإرجاع ملف اضغط «رجعو للنشيطة» بجانبه. وهذا غير «أرشيف الموكّلين» الخاص بالوثائق المصوّرة."
    ]
  },
  {
    "title": "٩. الصور وملفات PDF",
    "steps": [
      "افتح صفحة الموكّل أو الملف، ثم أضف صورة أو ملف PDF من هاتفك.",
      "أعطِ الوثيقة عنوانًا وصنفًا، واربطها بملف إن أردت.",
      "تُحفظ الوثائق المصوّرة مجموعة عند الموكّل، ويمكن فتحها وتكبيرها في أي وقت.",
      "تُصغَّر الصور الكبيرة تلقائيًا قبل الرفع. أما ملف PDF الكبير جدًا فيجب تقسيمه أو تصغيره قبل رفعه."
    ]
  },
  {
    "title": "١٠. التحديث التلقائي",
    "steps": [
      "تحديثات الموقع والخدمة تصل إلى التطبيق تلقائيًا دون أي تثبيت.",
      "إذا صدر تحديث للتطبيق نفسه، يُنزَّل في الخلفية ويظهر زر واحد: «حدّث الآن».",
      "اضغط الزر ووافق على التثبيت مرة واحدة؛ فنظام أندرويد يطلب موافقة المستخدم دائمًا، ولا يوجد تثبيت صامت خارج متجر Play.",
      "لا حاجة إلى حذف التطبيق أو إعادة إدخال الحساب بعد التحديث؛ تبقى البيانات كما هي."
    ]
  },
  {
    "title": "١١. المكتب والفريق وإسناد المهام",
    "steps": [
      "كل حساب هو صاحب مكتبه: بياناته (الموكّلين والملفات والمهام) هي بيانات المكتب.",
      "لإضافة الفريق، اضغط أيقونة الإعدادات في أعلى الشاشة، ثم «المكتب والفريق».",
      "يمكن لصاحب المكتب إنشاء حساب لكل عضو (كاتب أو مساعد أو محامٍ متدرب) باسم دخول وكلمة سر خاصين به، أو إرسال رمز دعوة إليه.",
      "رمز الدعوة صالح سبعة أيام ولاستعمال واحد: يُدخله العضو في خانة «رمز الدعوة» عند طلب الحساب، فيُفعَّل حسابه ويدخل إلى الفريق مباشرة دون انتظار موافقة المدير.",
      "عند كتابة مهمة جديدة، اختر لمن تذهب: لعضو بعينه من الفريق أو للجميع.",
      "كل عضو يرى في «مهام اليوم» مهامه والمهام المسندة للجميع، وصاحب المكتب يرى جميع المهام وحالتها ومن أُسندت إليه.",
      "عند إتمام المهمة يضغط العضو «انتهيت» ويكتب ما أنجزه، فيرى صاحب المكتب من أنهاها ومتى وماذا فعل، دون حاجة إلى الاتصال به.",
      "الأعضاء يعملون على بيانات المكتب المشتركة: الموكّلين والملفات والجلسات والمهام والوثائق.",
      "لا يستطيع العضو حذف الأعضاء ولا تغيير إعدادات المكتب ولا رؤية إدارة الحسابات؛ ذلك لصاحب المكتب وحده.",
      "إذا غادر عضو أو حذفه صاحب المكتب، تنقطع صلته بالمكتب فورًا ولا يعود يرى شيئًا منه، ويرجع إلى حسابه وبياناته الشخصية المحفوظة.",
      "كل مكتب معزول عن المكاتب الأخرى عزلًا كاملًا: لا يرى أي فريق بيانات مكتب آخر."
    ]
  },
  {
    "title": "١٢. أرشيف الموكّلين",
    "steps": [
      "ادخل إلى تبويب «الأرشيف»، أو اضغط بطاقة «أرشيف الموكّلين» في الصفحة الرئيسية.",
      "كل موكّل له أرشيفه الخاص: وثائقه المصوّرة وملفات PDF مجموعة عنده ومصنفة بنوع الوثيقة وسنة الأرشيف والملف المرتبط بها، مع ملاحظة وتاريخ الإضافة واسم من أضافها.",
      "لإضافة وثيقة، اضغط «زد وثيقة»، ثم اختر الموكّل والملف المرتبط إن وجد، وحدد نوع الوثيقة وعنوانها وسنة الأرشيف، وهي سنة الوثيقة نفسها ولو كانت قديمة.",
      "صوّر الوثيقة بالكاميرا أو اختر صورة أو ملف PDF من الهاتف. تُصغَّر الصور الكبيرة تلقائيًا قبل الرفع، أما ملف PDF الكبير جدًا فيجب تقسيمه أو تصغيره قبل رفعه.",
      "للبحث، اكتب اسم الموكّل أو رقم الملف أو نوع الوثيقة أو السنة أو كلمة من العنوان أو الملاحظة؛ تظهر النتائج فورًا أثناء الكتابة.",
      "الأرشيف مستف بنوع القضية: الجنحي وحده، الأسرة وحدها، التجاري وحده… اختر القسم من الأعلى ثم ابحث بالاسم داخله، فيظهر لك من ذلك القسم فقط. ويمكن أيضًا تصفية الأرشيف بالموكّل أو بنوع الوثيقة أو بسنة الأرشيف، والوثائق غير المرتبطة بملف تظهر في «الكل» وفي قسم «بلا ملف».",
      "إذا عاد الموكّل بعد سنوات وسأل عن وثائقه، ابحث باسمه أو بسنة الوثيقة وستجدها مصنفة عنده دون تقليب الأرشيف الورقي.",
      "افتح الوثيقة لعرضها مكبرة، أو نزّلها، أو اطبعها. ويمكن طباعة أوراق أرشيف الموكّل المعروضة دفعة واحدة.",
      "يمكن تعديل تصنيف الوثيقة وسنتها وملاحظتها ونقلها إلى موكّل أو ملف آخر من زر «عدّل التصنيف».",
      "حذف وثائق الأرشيف لصاحب المكتب وحده؛ أعضاء الفريق يضيفون الوثائق ويبحثون فيها ويعدّلون تصنيفها، ولا يحذفونها.",
      "أرشيف كل مكتب معزول عن المكاتب الأخرى: لا يرى أي فريق أرشيف مكتب آخر."
    ]
  },
  {
    "title": "١٣. الإعدادات",
    "steps": [
      "اضغط أيقونة الإعدادات في أعلى الشاشة بجانب اسم الحساب؛ الصفحة الرئيسية تبقى للعمل اليومي فقط.",
      "من الإعدادات تختار وضع الاستعمال: «تعديل» هو الوضع الافتراضي، وبه تدير عملك بنفسك وتضيف الموكّلين والملفات والمواعيد وتعدّلها وتتحمّل نتيجة أعمالك؛ أما «مشاهدة» فهو اختيار للاطّلاع فقط، وفيه تختفي أزرار الإضافة وتظهر رسالة «انت في وضع مشاهدة» مع زر «بدّل لوضع تعديل» للتبديل مباشرة.",
      "من الإعدادات أيضًا: «المكتب والفريق» لإضافة الأعضاء وإسناد المهام، و«دليل الاستعمال»، و«شروط الاستعمال وحماية البيانات».",
      "«الأتعاب» في الإعدادات خاصة بصاحب المكتب وحده: تُفعَّل برمز خاص بها، ولا يراها الكاتب ولا تظهر في رابط الموكّل، وتسجّل فيها الأتعاب المتفق عليها والدفعات (كاش أو بنك) والباقي عند كل موكّل.",
      "لتغيير كلمة سرك اضغط «بدل كلمة السر ديالي» داخل الإعدادات، وأدخل كلمة السر الحالية ثم الجديدة.",
      "إدارة الحسابات (الموافقة على الطلبات، التوقيف، تتبع الاشتراك) تظهر في الإعدادات للمدير وحده.",
      "للخروج من الحساب اضغط «خروج» في أسفل الإعدادات. يبقى الحساب مفتوحًا على الهاتف حتى تخرج بنفسك."
    ]
  },
  {
    "title": "أسئلة شائعة",
    "steps": [
      "لا أستطيع الدخول بعد طلب الحساب؟ الحساب ينتظر موافقة المدير أولًا؛ تواصل معه لتفعيله.",
      "زر «تتبع ملفات القضايا» لا يملأ الخانات؟ تأكد أن رقم الملف الكامل مُدخل في الملف بصيغة الرقم/الرمز/السنة، وحدّث التطبيق إلى آخر نسخة.",
      "صفحة تتبع ملفات القضايا بيضاء أو لا تُحمَّل؟ انتظر قليلًا ثم اضغط «أعد المحاولة»، أو «افتح في المتصفح» لفتحها في متصفح الهاتف.",
      "هل يختار التطبيق المحكمة أو يدخل رمز التحقق؟ لا. اختيار المحكمة وإدخال رمز التحقق يقوم بهما الكاتب بنفسه دائمًا.",
      "هل يُحفظ جديد الملف تلقائيًا؟ لا. يعرض التطبيق اقتراحًا، ولا يُحفظ إلا بعد مراجعتك وضغطك زر الحفظ.",
      "ماذا يرى الموكّل في رابطه الخاص؟ جديد ملفه فقط، دون أي بيانات شخصية أو داخلية.",
      "هل يعمل التطبيق دون اتصال؟ لا، يحتاج إلى الاتصال بالإنترنت لتصل البيانات والتحديثات وتبقى الحسابات محمية.",
      "نسيت كلمة السر؟ تواصل مع المدير ليعيد تعيينها لك. أما تغييرها بنفسك فمن «الإعدادات» ثم «بدل كلمة السر ديالي».",
      "ماذا يحدث إن لم أجدّد الاشتراك؟ يُوقَف الدخول إلى الحساب، لكن البيانات لا تُحذف وتبقى محفوظة، ويعود الحساب للعمل عند الأداء.",
      "كيف يدخل الكاتب إلى مكتب المحامي؟ ينشئ له صاحب المكتب حسابًا من «الإعدادات» ثم «المكتب والفريق»، أو يرسل إليه رمز دعوة يُدخله عند طلب الحساب.",
      "هل يرى العضو بياناته الشخصية أم بيانات المكتب؟ أثناء عضويته يرى بيانات المكتب فقط، وبياناته الشخصية تبقى محفوظة وتعود إليه إذا غادر الفريق.",
      "ماذا يحدث إذا حذف صاحب المكتب عضوًا؟ تنقطع صلة العضو بالمكتب فورًا ولا يعود يرى مهامه ولا ملفاته.",
      "عاد موكّل قديم بعد سنوات وطلب وثائقه؟ ادخل «أرشيف الموكّلين» وابحث باسمه أو بسنة الوثيقة أو برقم الملف، وستظهر وثائقه المصنفة فورًا.",
      "الوثيقة قديمة وتاريخها ليس تاريخ اليوم؟ أدخل سنة الوثيقة نفسها في خانة «سنة الأرشيف» عند إضافتها، وسيبقى تاريخ الإضافة محفوظًا وحده.",
      "هل يستطيع الكاتب حذف وثيقة من الأرشيف؟ لا، الحذف لصاحب المكتب وحده؛ الكاتب يضيف ويبحث ويعدّل التصنيف فقط.",
      "انتهى ملف ولم أعد أريده في القائمة النشيطة؟ اضغط «انتهاء الملف» بجانبه، فينتقل إلى «ملفات منتهية» دون حذف شيء، ويمكن إرجاعه في أي وقت بزر «رجعو للنشيطة»."
    ]
  }
];
  return (
    <div
      dir="rtl"
      lang="ar"
      className="fixed inset-0 z-50 overflow-y-auto bg-[var(--bg)]"
      role="dialog"
      aria-modal="true"
      aria-label="دليل الاستعمال"
    >
      <div className="mx-auto max-w-2xl px-4 pb-safe pt-safe">
        <div className="flex items-center justify-between gap-3 py-3">
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-12 items-center gap-2 text-lg font-bold text-[var(--brass)]"
          >
            <Icon d={I.back} size={22} /> رجوع
          </button>
        </div>
        <div className="dalil-title-row relative mx-auto w-full max-w-2xl">
          <ScalesImg className="dalil-scales-header dalil-scales-side-start" />
          <p className="text-xl font-extrabold text-[var(--text)]">دليل المحامي والكتّاب</p>
          <ScalesImg flip className="dalil-scales-header dalil-scales-side-end" />
        </div>
        <h1 className="mt-3 text-center text-3xl font-bold text-[var(--text)]">دليل الاستعمال</h1>
        <p className="mt-2 text-center text-lg text-[var(--dim)]">
          شرح كيفية استعمال التطبيق خطوة بخطوة، من طلب الحساب إلى إرسال جديد
          الملف إلى الموكّل.
        </p>
        <div className="mt-6 flex flex-col gap-6 pb-12">
          {sections.map((sec) => (
            <section
              key={sec.title}
              className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5"
            >
              <h2 className="text-xl font-bold text-[var(--brass)]">{sec.title}</h2>
              <ol className="mt-3 flex list-decimal flex-col gap-2 ps-6">
                {sec.steps.map((step) => (
                  <li key={step} className="text-lg leading-relaxed text-[var(--text)]">
                    {step}
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** شروط الاستعمال وحماية البيانات — صفحة كاملة بزر رجوع، مربوطة من الدخول
 *  وطلب الحساب ومن داخل التطبيق. */
function TermsPage({ onClose }: { onClose: () => void }) {
  const sections: { title: string; body: string[] }[] = [
    {
      title: "طبيعة الخدمة",
      body: [
        "«دليل المحامي والكتّاب» أداة تنظيم فقط: كتعاون المحامي ولا الكاتب ينظم الموكّلين والملفات والجلسات والمهام والوثائق ديالو.",
        "الخدمة ماشي استشارة قانونية، وما كتعوضش رأي المحامي ولا النصوص القانونية الجارية بها العمل.",
      ],
    },
    {
      title: "استقلالية الخدمة",
      body: [
        "هاد التطبيق أداة مساعدة مستقلة لتنظيم خدمة المكتب، وما كيمثلش وزارة العدل ولا المحاكم ولا أي جهة رسمية، وما عندو حتى صفة رسمية.",
        "الروابط الخارجية اللي في الخدمة (بحال تتبع ملفات القضايا) كتحل المصدر الرسمي مباشرة، والمعلومات الرسمية والتأكيد كيبقاو عند الجهة الرسمية صاحبة الموقع.",
      ],
    },
    {
      title: "القوالب والوثائق",
      body: [
        "القوالب اللي في الخدمة غير نماذج للمساعدة على الصياغة. خاص المحامي ولا الكاتب يراجع كل وثيقة ويتحقق من ملاءمتها للقضية وللقانون قبل التوقيع ولا الإيداع، والمسؤولية على اللي عمّر الوثيقة وودعها.",
        "الشهادات والوثائق الرسمية كتصدر غير من الإدارات والمحاكم المختصة؛ هاد الخدمة ما كتصدر حتى شهادة رسمية.",
      ],
    },
    {
      title: "البيانات وحمايتها",
      body: [
        "البيانات اللي كيدخلها صاحب الحساب (الموكّلين، أرقام بطاقة التعريف الوطنية، الملفات والوثائق) كتبقى ديال صاحب الحساب، وكتستعمل غير باش تقدم ليه الخدمة. هاد البيانات ما كتتباعش وما كتتشاركش مع أطراف أخرى.",
        "كل حساب كيشوف غير الخدمة ديالو بوحدها. المدير كيدير الحسابات (الموافقة على الدخول، التوقيف، تبديل كلمات السر وتتبع الخلاص)، وما كيدخلش لبيانات الموكّلين والملفات ديال صاحب الحساب إلا بطلب المساعدة من صاحب الحساب نفسه.",
        "معالجة المعطيات ذات الطابع الشخصي كتخضع للقانون رقم 09-08 المتعلق بحماية الأشخاص الذاتيين تجاه معالجة المعطيات ذات الطابع الشخصي. صاحب البيانات عندو الحق في الولوج إلى بياناته وتصحيحها وحذفها، ويقدر يمارس هاد الحقوق بالتواصل مع المدير.",
      ],
    },
    {
      title: "الشهر المجاني والاشتراك",
      body: [
        "الشهر الأول من استعمال الخدمة مجاني، ابتداء من تفعيل الحساب. من بعد، الاستعمال كيكون بالاشتراك الشهري المتفق عليه مع المدير.",
        "إلا ما تخلصش الاشتراك، يقدر المدير يحبس الحساب: صاحب الحساب ما يقدرش يدخل، ولكن البيانات ديالو ما كتمسحش وكتبقى محفوظة، وكيرجع الحساب يخدم ملي يخلص.",
      ],
    },
    {
      title: "مسؤولية صاحب الحساب",
      body: [
        "صاحب الحساب مسؤول على سرية كلمة السر ديالو وعلى أي استعمال كيتم بحسابو، ومسؤول كذلك على صحة ودقة البيانات اللي كيدخلها في الخدمة.",
        "إلا شك صاحب الحساب بلي كلمة السر ديالو تعرفات عند شي واحد آخر، خاصو يتواصل مع المدير في أقرب وقت باش تتبدل.",
      ],
    },
  ];
  return (
    <div
      dir="rtl"
      lang="ar"
      className="fixed inset-0 z-50 overflow-y-auto bg-[var(--bg)]"
      role="dialog"
      aria-modal="true"
      aria-label="شروط الاستعمال وحماية البيانات"
    >
      <div className="mx-auto max-w-2xl px-4 pb-safe pt-safe">
        <div className="flex items-center justify-between gap-3 py-3">
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-12 items-center gap-2 text-lg font-bold text-[var(--brass)]"
          >
            <Icon d={I.back} size={22} /> رجع
          </button>
        </div>
        <h1 className="text-3xl font-bold text-[var(--text)]">
          شروط الاستعمال وحماية البيانات
        </h1>
        <p className="mt-2 text-lg text-[var(--dim)]">
          هاد الصفحة كتشرح شروط استعمال خدمة «دليل المحامي والكتّاب» وكيفاش كتحمى
          البيانات فيها. بطلبك حساب ولا باستعمالك الخدمة، كتوافق على هاد الشروط.
        </p>
        <div className="mt-6 flex flex-col gap-6 pb-12">
          {sections.map((sec) => (
            <section
              key={sec.title}
              className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5"
            >
              <h2 className="text-xl font-bold text-[var(--text)]">{sec.title}</h2>
              {sec.body.map((para) => (
                <p key={para} className="mt-2 text-lg leading-relaxed text-[var(--text)]">
                  {para}
                </p>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** First run, owner only: create his admin account to start accounts. */
function SetupScreen({
  data,
  onToken,
  onDemo,
}: {
  data: Data;
  onToken: (token: string) => void;
  onDemo: () => void;
}) {
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [profession, setProfession] = useState<"lawyer" | "clerk">("clerk");
  const [claimLegacy, setClaimLegacy] = useState(false);
  const [err, setErr] = useState("");
  const [showTerms, setShowTerms] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api.setupFirstAdmin({ name: name.trim(), username, password, profession, claimLegacy }),
    onSuccess: (r) => onToken(r.token),
    onError: (e) => setErr(e.message),
  });
  return (
    <AuthShell
      title="صايب حساب المدير"
      sub="من دابا كل محامي ولا كاتب غادي يكون عندو حسابو وخدمتو بوحدها. انت المدير: كتوافق على اللي يدخل وكتوقف اللي بغيتي، وحتى واحد ما يشوف خدمة الآخر."
    >
      <form
        className="mt-6 flex w-full flex-col gap-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!name.trim()) return setErr("خاص الاسم والاسم العائلي");
          if (username.trim().length < 3) return setErr("اسم الدخول خاصو يكون 3 ديال الحروف ولا الأرقام على الأقل");
          if (password.length < 8 || !/[A-Za-z\u0600-\u06FF]/.test(password) || !/\d/.test(password)) return setErr("كلمة السر خاصها تكون قوية: 8 على الأقل، فيهم حرف ورقم");
          setErr("");
          save.mutate();
        }}
      >
        <Field label="الاسم والاسم العائلي *">
          <input {...FIELDS.setupFirstAdmin.name} aria-label="الاسم والاسم العائلي" autoComplete="name" className={authInputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: عبدو القيصر" />
        </Field>
        <Field label="اسم الدخول *">
          <input {...FIELDS.setupFirstAdmin.username} aria-label="اسم الدخول" autoComplete="username" dir="ltr" className={`${authInputCls} text-left`} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="ahmed.lawyer" />
        </Field>
        <UsernameHint />
        <Field label="كلمة السر *">
          <input {...FIELDS.setupFirstAdmin.password} type="password" aria-label="كلمة السر" autoComplete="new-password" dir="ltr" className={`${authInputCls} text-left`} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••" />
        </Field>
        <ProfessionSelect value={profession} onChange={setProfession} label="المهنة" />
        {data.legacyUnclaimed && (
          <label className="flex items-start gap-3 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-semibold text-[var(--text)]">
            <input
              type="checkbox"
              aria-label="الخدمة اللي كاينة دابا ديالي أنا"
              className="mt-1 h-6 w-6 shrink-0"
              checked={claimLegacy}
              onChange={(e) => setClaimLegacy(e.target.checked)}
            />
            <span>
              الخدمة اللي كاينة دابا في التطبيق (الموكّلين والملفات والمهام) ديالي أنا، دخلها لحسابي.
              <span className="block font-normal text-[var(--dim)]">
                إلا كانت ديال باك، خليها بلا ما تعلم: من بعد صايب ليه حسابو من «إدارة الحسابات»
                وعطيها ليه، وغادي يلقى خدمتو واجدة في حسابو.
              </span>
            </span>
          </label>
        )}
        <FormError msg={err} />
        <button type="submit" className={primaryBtn} disabled={save.isPending}>
          <Icon d={I.lock} /> صايب حسابي وادخل
        </button>
      </form>
      <button
        type="button"
        onClick={() => setShowTerms(true)}
        className="mt-5 flex min-h-12 items-center justify-center gap-2 text-base font-bold text-[var(--brass)] underline"
      >
        <Icon d={I.file} size={20} /> شروط الاستعمال وحماية البيانات
      </button>
      {showTerms && <TermsPage onClose={() => setShowTerms(false)} />}
      <DemoEntryButton onDemo={onDemo} />
    </AuthShell>
  );
}

/** Sign-in for everyone; new lawyers/clerks request an account here. */
function LoginScreen({
  data,
  onToken,
  onAdmin,
  onDemo,
}: {
  data: Data;
  onToken: (token: string) => void;
  onAdmin: () => void;
  onDemo: () => void;
}) {
  const [tab, setTab] = useState<"login" | "register">(data.needsSetup ? "register" : "login");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [profession, setProfession] = useState<"lawyer" | "clerk">("clerk");
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [agreedTerms, setAgreedTerms] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [totp, setTotp] = useState("");

  const login = useMutation({
    mutationFn: () => api.login({ username, password, totp }),
    onSuccess: (r) => onToken(r.token),
    onError: (e) => setErr(e.message),
  });
  const register = useMutation({
    mutationFn: () =>
      api.register({ name: name.trim(), username, password, profession, inviteCode: inviteCode.trim() }),
    onSuccess: (r) => {
      setErr("");
      setDone(r.joinedOffice
        ? "تصايب حسابك ودخلتي لفريق المكتب. سجل الدخول باسم الدخول وكلمة السر ديالك وغادي تلقى مهام المكتب."
        : "تسجل طلب الحساب. تسنى المدير يوافق عليك، ومن بعد سجل الدخول باسم الدخول وكلمة السر ديالك.");
      setTab("login");
      setPassword("");
    },
    onError: (e) => setErr(e.message),
  });

  return (
    <AuthShell
      title={tab === "login" ? "سجل الدخول" : "طلب حساب جديد"}
      sub="كل محامي ولا كاتب عندو حسابو وخدمتو بوحدها: الموكّلين والملفات والمهام ديالك ما كيشوفهم حتى واحد آخر."
    >
      <div className="mt-6 grid grid-cols-2 gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1" role="group" aria-label="الدخول ولا طلب حساب">
        <button
          type="button"
          aria-pressed={tab === "login"}
          onClick={() => { setTab("login"); setErr(""); }}
          className={`min-h-13 rounded-xl px-3 py-3 text-lg font-bold ${tab === "login" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
        >
          عندي حساب
        </button>
        <button
          type="button"
          aria-pressed={tab === "register"}
          onClick={() => { setTab("register"); setErr(""); setDone(""); }}
          className={`min-h-13 rounded-xl px-3 py-3 text-lg font-bold ${tab === "register" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
        >
          حساب جديد
        </button>
      </div>

      {done && (
        <p role="status" className="mt-4 rounded-2xl bg-[var(--ok-bg)] px-4 py-3 text-base font-semibold text-[var(--ok)]">
          {done}
        </p>
      )}

      {tab === "login" ? (
        <form
          className="mt-5 flex w-full flex-col gap-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!username.trim()) return setErr("دخل اسم الدخول");
            if (!password) return setErr("دخل كلمة السر");
            setErr("");
            login.mutate();
          }}
        >
          <Field label="اسم الدخول">
            <input {...FIELDS.login.username} aria-label="اسم الدخول" autoComplete="username" dir="ltr" className={`${authInputCls} text-left`} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="ahmed.lawyer" />
          </Field>
          <Field label="كلمة السر">
            <input {...FIELDS.login.password} type="password" aria-label="كلمة السر" autoComplete="current-password" dir="ltr" className={`${authInputCls} text-left`} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••" />
          </Field>
          <Field label="كود التيليفون (إلا مفعل الكود الثاني)">
            <input type="text" aria-label="كود التيليفون" autoComplete="one-time-code" dir="ltr" inputMode="numeric" maxLength={6}
              className={`${authInputCls} text-center tracking-[0.5em]`} value={totp}
              onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))} placeholder="000000" />
          </Field>
          <FormError msg={err} />
          <button type="submit" className={primaryBtn} disabled={login.isPending}>
            <Icon d={I.lock} /> دخول
          </button>
          <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-center text-base font-semibold text-[var(--text)]">
            من بعد ما تدخل، غادي تبقى داخل في هاد الهاتف حتى تبرك على «خروج» بنفسك — ما
            غاديش يعاود يطلب ليك كلمة السر كل مرة.
          </p>
          <p className="text-center text-base text-[var(--dim)]">
            نسيتي كلمة السر؟ هضر مع المدير، هو يقدر يدير ليك وحدة جديدة.
          </p>
        </form>
      ) : (
        <form
          className="mt-5 flex w-full flex-col gap-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!name.trim()) return setErr("خاص الاسم والاسم العائلي");
            if (username.trim().length < 3) return setErr("اسم الدخول خاصو يكون 3 ديال الحروف ولا الأرقام على الأقل");
            if (password.length < 8 || !/[A-Za-z\u0600-\u06FF]/.test(password) || !/\d/.test(password)) return setErr("كلمة السر خاصها تكون قوية: 8 على الأقل، فيهم حرف ورقم");
            if (!agreedTerms) return setErr("خاصك تقرا وتوافق على شروط الاستعمال وحماية البيانات قبل ما تصيفط الطلب");
            setErr("");
            register.mutate();
          }}
        >
          <Field label="الاسم والاسم العائلي *">
            <input {...FIELDS.register.name} aria-label="الاسم والاسم العائلي" autoComplete="name" className={authInputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: محمد العلوي" />
          </Field>
          <Field label="اسم الدخول *">
            <input {...FIELDS.register.username} aria-label="اسم الدخول" autoComplete="username" dir="ltr" className={`${authInputCls} text-left`} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="ahmed.lawyer" />
          </Field>
          <UsernameHint />
          <Field label="كلمة السر *">
            <input {...FIELDS.register.password} type="password" aria-label="كلمة السر" autoComplete="new-password" dir="ltr" className={`${authInputCls} text-left`} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••" />
          </Field>
          <ProfessionSelect value={profession} onChange={setProfession} label="المهنة" />
          <Field label="رمز الدعوة (إلا عطاه ليك مول المكتب)">
            <input aria-label="رمز الدعوة" dir="ltr" className={`${authInputCls} text-left`} value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} placeholder="DALIL-XXXXXX-XXXXXX" />
          </Field>
          <div className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3">
            <label className="flex items-start gap-3 text-base font-semibold text-[var(--text)]">
              <input
                type="checkbox"
                aria-label="قريت ووافقت على شروط الاستعمال وحماية البيانات"
                className="mt-1 h-6 w-6 shrink-0"
                checked={agreedTerms}
                onChange={(e) => setAgreedTerms(e.target.checked)}
              />
              <span>قريت ووافقت على شروط الاستعمال وحماية البيانات *</span>
            </label>
            <button
              type="button"
              onClick={() => setShowTerms(true)}
              className="mt-1 flex min-h-12 items-center gap-2 text-base font-bold text-[var(--brass)] underline"
            >
              <Icon d={I.file} size={20} /> قرا شروط الاستعمال وحماية البيانات كاملة
            </button>
          </div>
          <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-base text-[var(--dim)]">
            ملي تصيفط الطلب، المدير خاصو يوافق عليك أولا. إلا عندك رمز دعوة من مول مكتب،
            دخلو وغادي يتفعل حسابك وتدخل نيشان لفريق المكتب بلا انتظار.
          </p>
          <FormError msg={err} />
          <button type="submit" className={primaryBtn} disabled={register.isPending || !agreedTerms}>
            صيفط طلب الحساب
          </button>
        </form>
      )}

      <button
        type="button"
        onClick={() => setShowTerms(true)}
        className="mt-5 flex min-h-12 items-center justify-center gap-2 text-base font-bold text-[var(--brass)] underline"
      >
        <Icon d={I.file} size={20} /> شروط الاستعمال وحماية البيانات
      </button>
      {showTerms && <TermsPage onClose={() => setShowTerms(false)} />}
      <a href="/client" className="mt-2 flex min-h-12 items-center justify-center gap-2 text-base font-bold text-[var(--brass)] underline">
        أنا موكّل، بغيت نتبع ملفي عند المحامي
      </a>
      <DemoEntryButton onDemo={onDemo} />
      {data.isPlatformOwner && !data.needsSetup && (
        <button
          type="button"
          onClick={onAdmin}
          className="mt-5 flex min-h-12 items-center justify-center gap-2 text-base font-bold text-[var(--brass)] underline"
        >
          <Icon d={I.users} size={20} /> أنا المدير: إدارة الحسابات
        </button>
      )}
    </AuthShell>
  );
}

/* ---------- trial / paid-until dates (admin) ---------- */
const fmtAccountDate = new Intl.DateTimeFormat("ar-MA-u-nu-latn", {
  day: "numeric",
  month: "long",
  year: "numeric",
});
/** آخر أجل كيغطي الحساب: الخلاص إلا كان أبعد من نهاية الشهر المجاني. */
function accountDeadline(a: Account): { ts: number; kind: "trial" | "paid" } | null {
  const trial = a.trialEndsAt ?? null;
  const paid = a.paidUntil ?? null;
  if (trial === null && paid === null) return null;
  if (paid !== null && (trial === null || paid >= trial)) return { ts: paid, kind: "paid" };
  return { ts: trial as number, kind: "trial" };
}
const daysUntil = (ts: number) => Math.ceil((ts - Date.now()) / 86_400_000);
const deadlineLabel = (kind: "trial" | "paid") =>
  kind === "paid" ? "الخلاص" : "الشهر المجاني";

/** Admin panel: approve who enters, create accounts, reset passwords. */
function AdminPanel({
  data,
  token,
  onClose,
}: {
  data: Data;
  token: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [profession, setProfession] = useState<"lawyer" | "clerk">("clerk");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [claimLegacy, setClaimLegacy] = useState(false);
  const [makePrimary, setMakePrimary] = useState(false);
  const [resetId, setResetId] = useState<number | null>(null);
  const [resetConfirmName, setResetConfirmName] = useState("");
  const [resetIdentity, setResetIdentity] = useState(false);
  const [tempIssued, setTempIssued] = useState<{ accountId: number; tempPassword: string; expiresAt: number } | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [paidDrafts, setPaidDrafts] = useState<Record<number, string>>({});
  const [entryCode, setEntryCode] = useState("");
  const [entryExpiresAt, setEntryExpiresAt] = useState(0);
  const [entryLeft, setEntryLeft] = useState(0);
  const [identityCode, setIdentityCode] = useState<{ accountId: number; code: string; officeName: string } | null>(null);
  useEffect(() => {
    if (!entryExpiresAt) return;
    const tick = () => setEntryLeft(Math.max(0, Math.ceil((entryExpiresAt - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 500);
    return () => clearInterval(t);
  }, [entryExpiresAt]);

  const act = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => invalidate(),
    onError: (e) => setErr(e.message),
  });
  const run = (fn: () => Promise<unknown>, okMsg: string) => {
    setErr("");
    setDone("");
    act.mutate(fn, { onSuccess: () => setDone(okMsg) });
  };

  const create = useMutation({
    mutationFn: () =>
      api.adminCreateAccount({
        token, name: name.trim(), username, password, profession, role,
        claimLegacy, makePrimary,
      }),
    onSuccess: () => {
      setDone(`تصايب حساب ${name.trim()}. عطيه اسم الدخول «${username.trim().toLowerCase()}» وكلمة السر اللي درتي ليه، وغادي يدخل يلقى خدمتو بوحدها.`);
      setName(""); setUsername(""); setPassword("");
      setClaimLegacy(false); setMakePrimary(false); setRole("member");
      invalidate();
    },
    onError: (e) => setErr(e.message),
  });

  const order = { pending: 0, active: 1, disabled: 2 } as const;
  const accounts = [...data.accounts].sort(
    (a, b) => order[a.status] - order[b.status] || a.id - b.id,
  );
  const expiringSoon = accounts
    .filter((a) => a.status === "active")
    .map((a) => ({ a, deadline: accountDeadline(a) }))
    .filter(
      (x): x is { a: Account; deadline: { ts: number; kind: "trial" | "paid" } } =>
        x.deadline !== null && daysUntil(x.deadline.ts) <= 7,
    )
    .sort((x, y) => x.deadline.ts - y.deadline.ts);

  return (
    <div dir="rtl" lang="ar" className="baron-shell min-h-dvh-safe bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto max-w-2xl px-4 pb-safe pt-safe">
        <div className="flex items-center justify-between gap-3 py-3">
          <h1 className="flex items-center gap-2 text-2xl font-bold text-[var(--text)]">
            <Icon d={I.users} /> إدارة الحسابات
          </h1>
          <button type="button" className={ghostBtn} onClick={onClose}>
            <Icon d={I.back} size={20} /> رجع
          </button>
        </div>
        <p className="text-base text-[var(--dim)]">
          انت المدير: كتوافق على اللي يدخل، كتوقف اللي بغيتي، وكتبدل كلمة السر للي نساها. خدمة كل
          واحد كتبقى عندو بوحدها، ما كتشوفش خدمة الآخرين.
        </p>
        <FormError msg={err} />
        {done && (
          <p role="status" className="mt-3 rounded-2xl bg-[var(--ok-bg)] px-4 py-3 text-base font-semibold text-[var(--ok)]">
            {done}
          </p>
        )}

        {data.pendingCount > 0 && (
          <p className="mt-4 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-lg font-bold text-[var(--text)]">
            كاينين {data.pendingCount} طلبات كيتسناو الموافقة ديالك.
          </p>
        )}

        <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="text-xl font-bold text-[var(--text)]">كود دخول لشخص جديد</h2>
          <p className="mt-1 text-base text-[var(--dim)]">
            صايب كود وصيفطو لأي واحد بغا يدخل: يكتبو في خانة «رمز الدعوة» ملي يصايب
            الحساب، ويدخل نيشان بلا ما يتسنى القبول. كل مرة كيتصايب كود جديد مختلف،
            كيستعمل مرة وحدة وكيسالي في 15 دقيقة. إلا صايبتي كود آخر، القديم
            كيتلغى نيشان. صيفطو غير للشخص اللي بغا يدخل دابا.
          </p>
          <button
            type="button"
            className={`${primaryBtn} mt-4`}
            onClick={() => {
              setErr(""); setDone("");
              api.adminCreateEntryCode({ token })
                .then((r) => { setEntryCode(r.code); setEntryExpiresAt(r.expiresAt); })
                .catch((e) => setErr(e.message));
            }}
          >
            <Icon d={I.plus} /> صايب كود دخول
          </button>
          {entryCode && (
            <>
              <p className="mt-3 rounded-2xl bg-[var(--brass-bg)] px-4 py-4 text-center text-2xl font-extrabold tracking-wider text-[var(--text)]" dir="ltr">
                {entryCode}
              </p>
              <p role="status" className={`mt-2 text-center text-lg font-extrabold ${entryLeft > 0 ? "text-[var(--danger)]" : "text-[var(--dim)]"}`}>
                {entryLeft > 0 ? `الكود كيسالي في ${Math.floor(entryLeft / 60)}:${String(entryLeft % 60).padStart(2, "0")} — صيفطو دابا` : "سالى هاد الكود، صايب كود جديد"}
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  className={`${ghostBtn} flex-1`}
                  onClick={() => {
                    navigator.clipboard?.writeText(entryCode).catch(() => {});
                    setDone("تنسخ الكود، لصقو فين بغيتي تصيفطو.");
                  }}
                >
                  نسخ الكود
                </button>
                <a
                  className={`${ghostBtn} flex-1`}
                  target="_blank"
                  rel="noreferrer"
                  href={`https://wa.me/?text=${encodeURIComponent(`السلام، هادا كود الدخول ديالك لتطبيق دليل المحامي والكتّاب: ${entryCode}\nدخل للتطبيق، ضغط «طلب حساب جديد»، وكتب الكود في خانة «رمز الدعوة» وغادي تدخل نيشان. الكود صالح 15 دقيقة ولاستعمال واحد.`)}`}
                >
                  صيفط في واتساب
                </a>
              </div>
            </>
          )}
        </section>
        {identityCode && (
          <section className="mt-5 rounded-3xl border border-[var(--brass)] bg-[var(--surface)] p-5">
            <h2 className="text-xl font-bold text-[var(--text)]">كود هوية مكتب {identityCode.officeName}</h2>
            <p className="mt-1 text-base text-[var(--dim)]">
              صيفط هاد الكود للمحامي من بعد ما يخلص 1000 درهم. مربوط بمكتبو بوحدو،
              كيستعمل مرة وحدة، وكيسالي في 30 يوم. إلا صايبتي كود آخر لنفس المكتب، القديم كيتلغى.
            </p>
            <p className="mt-3 rounded-2xl bg-[var(--brass-bg)] px-4 py-4 text-center text-2xl font-extrabold tracking-wider text-[var(--text)]" dir="ltr">
              {identityCode.code}
            </p>
            <div className="mt-3 flex gap-2">
              <button type="button" className={`${ghostBtn} flex-1`}
                onClick={() => { navigator.clipboard?.writeText(identityCode.code).catch(() => {}); setDone("تنسخ كود الهوية."); }}>
                نسخ الكود
              </button>
              <a className={`${ghostBtn} flex-1`} target="_blank" rel="noreferrer"
                href={`https://wa.me/?text=${encodeURIComponent(`السلام أستاذ، هادا كود تفعيل هوية مكتبك في التطبيق: ${identityCode.code}\nدخل لـ«حسابي»، خانة «هوية المكتب»، وكتب الكود باش تدخل سميت مكتبك واللوغو ديالك. الكود لاستعمال واحد.`)}`}>
                صيفط في واتساب
              </a>
            </div>
          </section>
        )}
        {expiringSoon.length > 0 && (
          <div className="mt-4 rounded-2xl bg-[var(--danger-bg)] px-4 py-3">
            <p className="text-lg font-bold text-[var(--danger)]">
              قرب يسالي ليهم المجاني ولا الخلاص (7 أيام ولا أقل) — صيفط ليهم مساج:
            </p>
            <ul className="mt-2 flex flex-col gap-1.5">
              {expiringSoon.map(({ a, deadline }) => {
                const left = daysUntil(deadline.ts);
                return (
                  <li key={a.id} className="flex flex-wrap items-center gap-2 text-base font-semibold text-[var(--text)]">
                    <span>
                      {a.name} — {deadlineLabel(deadline.kind)} كيسالي في{" "}
                      {fmtAccountDate.format(new Date(deadline.ts))}
                    </span>
                    <Badge tone={left <= 0 ? "danger" : "brass"}>
                      {left <= 0 ? "سالي ديجا" : left === 1 ? "بقى نهار واحد" : `بقى ${left} أيام`}
                    </Badge>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {data.legacyUnclaimed && (
          <p className="mt-4 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-semibold text-[var(--text)]">
            الخدمة القديمة (الموكّلين والملفات والمهام اللي كانو قبل الحسابات) باقي ما تعينات لحتى
            حساب. عينها لصاحبها من الزر اللي حدا حسابو، ولا ملي تصايب ليه حساب جديد علم على
            «عطيه الخدمة القديمة».
          </p>
        )}

        <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="text-xl font-bold text-[var(--text)]">صايب حساب لواحد آخر</h2>
          <p className="mt-1 text-base text-[var(--dim)]">
            مثال: حساب باك. اختار ليه اسم دخول وكلمة سر ساهلة يحفظها وقولهم ليه.
          </p>
          <form
            className="mt-4 flex flex-col gap-4"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (!name.trim()) return setErr("خاص الاسم والاسم العائلي");
              if (username.trim().length < 3) return setErr("اسم الدخول خاصو يكون 3 ديال الحروف ولا الأرقام على الأقل");
              if (password.length < 8 || !/[A-Za-z\u0600-\u06FF]/.test(password) || !/\d/.test(password)) return setErr("كلمة السر خاصها تكون قوية: 8 على الأقل، فيهم حرف ورقم");
              setErr(""); setDone("");
              create.mutate();
            }}
          >
            <Field label="الاسم والاسم العائلي *">
              <input {...FIELDS.adminCreateAccount.name} aria-label="اسم صاحب الحساب" className={authInputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: محمد العلوي" />
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="اسم الدخول *">
                <input {...FIELDS.adminCreateAccount.username} aria-label="اسم الدخول ديال الحساب الجديد" dir="ltr" className={`${authInputCls} text-left`} value={username} onChange={(e) => setUsername(e.target.value)} placeholder="baba.clerk" />
              </Field>
              <Field label="كلمة السر *">
                <input {...FIELDS.adminCreateAccount.password} type="password" aria-label="كلمة السر ديال الحساب الجديد" dir="ltr" className={`${authInputCls} text-left`} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••" />
              </Field>
            </div>
            <UsernameHint />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <ProfessionSelect value={profession} onChange={setProfession} label="المهنة" />
              <Field label="الصلاحية">
                <select aria-label="صلاحية الحساب" className={authInputCls} value={role} onChange={(e) => setRole(e.target.value as "admin" | "member")}>
                  <option value="member">عضو عادي (غير خدمتو)</option>
                  <option value="admin">مدير (يوافق على الحسابات)</option>
                </select>
              </Field>
            </div>
            {data.legacyUnclaimed && (
              <label className="flex items-start gap-3 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-semibold text-[var(--text)]">
                <input type="checkbox" aria-label="عطيه الخدمة القديمة" className="mt-1 h-6 w-6 shrink-0" checked={claimLegacy} onChange={(e) => setClaimLegacy(e.target.checked)} />
                <span>عطيه الخدمة القديمة اللي كاينة دابا في التطبيق (الموكّلين والملفات والمهام).</span>
              </label>
            )}
            <label className="flex items-start gap-3 rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-base font-semibold text-[var(--text)]">
              <input type="checkbox" aria-label="الحساب الرئيسي ديال الوالد" className="mt-1 h-6 w-6 shrink-0" checked={makePrimary} onChange={(e) => setMakePrimary(e.target.checked)} />
              <span>
                هادا الحساب الرئيسي (ديال الوالد).
                <span className="block font-normal text-[var(--dim)]">
                  حنان كترتب غير خدمة هاد الحساب ملي تصيفط ليها الوثائق في المحادثة، وما كتقيسش
                  خدمة الحسابات الآخرين.
                </span>
              </span>
            </label>
            <button type="submit" className={primaryBtn} disabled={create.isPending}>
              <Icon d={I.plus} /> صايب الحساب
            </button>
          </form>
        </section>

        <section className="mt-6 pb-10">
          <h2 className="text-xl font-bold text-[var(--text)]">الحسابات ({accounts.length})</h2>
          {accounts.length === 0 && (
            <p className="mt-3 rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
              باقي ما كاين حتى حساب.
            </p>
          )}
          <div className="mt-3 flex flex-col gap-3">
            {accounts.map((a) => (
              <article key={a.id} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-xl font-bold text-[var(--text)]">{a.name}</h3>
                    <p className="text-base text-[var(--dim)]" dir="ltr">
                      {a.username}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Badge tone={a.status === "active" ? "ok" : a.status === "pending" ? "brass" : "danger"}>
                      {statusLabel(a.status)}
                    </Badge>
                    <Badge tone="dim">{professionLabel(a.profession)}</Badge>
                    {a.role === "admin" && <Badge tone="brass">مدير</Badge>}
                    {a.isPrimary && <Badge tone="brass">الرئيسي (الوالد)</Badge>}
                    {data.account?.id === a.id && <Badge tone="ok">حسابك</Badge>}
                  </div>
                </div>

                {(() => {
                  const deadline = accountDeadline(a);
                  const left = deadline ? daysUntil(deadline.ts) : null;
                  const draft =
                    paidDrafts[a.id] ??
                    (a.paidUntil ? toKey(new Date(a.paidUntil)) : "");
                  return (
                    <div className="mt-4 rounded-2xl bg-[var(--surface-alt)] px-4 py-3">
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-base font-semibold text-[var(--text)]">
                        <span>
                          بداية الحساب:{" "}
                          {fmtAccountDate.format(new Date(a.approvedAt ?? a.createdAt))}
                        </span>
                        <span>
                          نهاية الشهر المجاني:{" "}
                          {a.trialEndsAt
                            ? fmtAccountDate.format(new Date(a.trialEndsAt))
                            : "ما محدداش"}
                        </span>
                        <span>
                          مخلص حتى:{" "}
                          {a.paidUntil
                            ? fmtAccountDate.format(new Date(a.paidUntil))
                            : "ما كاينش خلاص مسجل"}
                        </span>
                        {deadline && left !== null && left <= 7 && (
                          <Badge tone={left <= 0 ? "danger" : "brass"}>
                            {left <= 0
                              ? `سالي ${deadlineLabel(deadline.kind)} ديجا`
                              : left === 1
                                ? `بقى نهار واحد على نهاية ${deadlineLabel(deadline.kind)}`
                                : `بقى ${left} أيام على نهاية ${deadlineLabel(deadline.kind)}`}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-3 flex flex-wrap items-end gap-2">
                        <Field label={`مخلص حتى (تاريخ) — ${a.name}`}>
                          <input
                            type="date"
                            aria-label={`تاريخ الخلاص حتى لـ ${a.name}`}
                            className={authInputCls}
                            value={draft}
                            onChange={(e) =>
                              setPaidDrafts((prev) => ({ ...prev, [a.id]: e.target.value }))
                            }
                          />
                        </Field>
                        <button
                          type="button"
                          className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--ok-bg)] px-4 text-base font-bold text-[var(--ok)] disabled:opacity-50"
                          disabled={act.isPending || !draft}
                          onClick={() =>
                            run(
                              () =>
                                api.adminSetPaidUntil({
                                  token,
                                  accountId: a.id,
                                  paidUntil: new Date(`${draft}T23:59:59`).getTime(),
                                }),
                              `تسجل خلاص ${a.name} حتى ${fmtAccountDate.format(new Date(`${draft}T12:00:00`))}.`,
                            )
                          }
                        >
                          <Icon d={I.check} size={20} /> حفظ تاريخ الخلاص
                        </button>
                        {(a.paidUntil || draft) && (
                          <button
                            type="button"
                            className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)] disabled:opacity-50"
                            disabled={act.isPending}
                            onClick={() => {
                              setPaidDrafts((prev) => ({ ...prev, [a.id]: "" }));
                              if (a.paidUntil)
                                run(
                                  () =>
                                    api.adminSetPaidUntil({
                                      token,
                                      accountId: a.id,
                                      paidUntil: null,
                                    }),
                                  `تمسح تاريخ خلاص ${a.name}.`,
                                );
                            }}
                          >
                            <Icon d={I.x} size={20} /> مسح
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}

                <div className="mt-4 flex flex-wrap gap-2">
                  {a.status === "pending" && (
                    <button type="button" className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--ok-bg)] px-4 text-base font-bold text-[var(--ok)]" disabled={act.isPending}
                      onClick={() => run(() => api.adminSetAccountStatus({ token, accountId: a.id, status: "active" }), `توافق على ${a.name}، يقدر يدخل دابا بحسابو.`)}>
                      <Icon d={I.check} size={20} /> وافق وفعل
                    </button>
                  )}
                  {a.status === "disabled" && (
                    <button type="button" className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--ok-bg)] px-4 text-base font-bold text-[var(--ok)]" disabled={act.isPending}
                      onClick={() => run(() => api.adminSetAccountStatus({ token, accountId: a.id, status: "active" }), `تفعل حساب ${a.name} من جديد.`)}>
                      <Icon d={I.check} size={20} /> فعل من جديد
                    </button>
                  )}
                  {a.status === "active" && data.account?.id !== a.id && (
                    <button type="button" className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]" disabled={act.isPending}
                      onClick={() => run(() => api.adminSetAccountStatus({ token, accountId: a.id, status: "disabled" }), `توقف حساب ${a.name}. خدمتو باقية محفوظة، غير ما يقدرش يدخل.`)}>
                      <Icon d={I.lock} size={20} /> وقف الحساب
                    </button>
                  )}
                  <button type="button" className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--surface-alt)] px-4 text-base font-bold text-[var(--text)]"
                    onClick={() => { setResetId(resetId === a.id ? null : a.id); setResetConfirmName(""); setResetIdentity(false); }}>
                    <Icon d={I.edit} size={20} /> استرجاع كلمة السر
                  </button>
                  {data.legacyUnclaimed && a.status === "active" && (
                    <button type="button" className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--brass-bg)] px-4 text-base font-bold text-[var(--brass)]" disabled={act.isPending}
                      onClick={() => run(() => api.adminClaimLegacy({ token, accountId: a.id }), `تعينات الخدمة القديمة لحساب ${a.name}، وولا هو الحساب الرئيسي.`)}>
                      <Icon d={I.folder} size={20} /> عطيه الخدمة القديمة
                    </button>
                  )}
                  {!a.isPrimary && a.status === "active" && (
                    <button type="button" className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--surface-alt)] px-4 text-base font-bold text-[var(--text)]" disabled={act.isPending}
                      onClick={() => run(() => api.adminSetPrimary({ token, accountId: a.id }), `ولا حساب ${a.name} هو الرئيسي اللي كترتبو حنان.`)}>
                      <Icon d={I.checkSquare} size={20} /> ديره الرئيسي
                    </button>
                  )}
                  {data.account?.id !== a.id && (<>
                    {a.profession === "lawyer" && (
                      <button type="button" className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--brass-bg)] px-4 text-base font-bold text-[var(--brass)]"
                        onClick={() => { setErr(""); setDone("");
                          api.adminGenerateIdentityCode({ token, accountId: a.id })
                            .then((r) => setIdentityCode({ accountId: a.id, code: r.code, officeName: r.officeName }))
                            .catch((e) => setErr(e.message)); }}>
                        صايب كود هوية المكتب (1000 درهم)
                      </button>
                    )}
                    <button type="button" className="flex min-h-12 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
                      onClick={() => setDeleteId(deleteId === a.id ? null : a.id)}>
                      <Icon d={I.trash} size={20} /> حيد الحساب
                    </button>
                  </>)}
                </div>

                {resetId === a.id && (
                  <form
                    className="mt-4 flex flex-col gap-3 rounded-2xl bg-[var(--surface-alt)] p-4"
                    onSubmit={async (e: FormEvent) => {
                      e.preventDefault();
                      setErr("");
                      try {
                        const r = await api.adminResetPassword({
                          token, accountId: a.id,
                          confirmName: resetConfirmName, identityVerified: resetIdentity,
                        });
                        setTempIssued({ accountId: a.id, tempPassword: r.tempPassword, expiresAt: r.expiresAt });
                        setResetId(null);
                        invalidate();
                      } catch (err2) {
                        setErr(err2 instanceof Error ? err2.message : "وقع مشكل");
                      }
                    }}
                  >
                    <p className="text-base font-semibold text-[var(--text)]">
                      غادي تصايب كلمة سر مؤقتة لـ{a.name}: كتسالي في 15 دقيقة،
                      كتخدم مرة وحدة، كلمة السر القديمة كتحرق والجلسات كتسد،
                      وملي يدخل بيها خاصو يبدلها نيشان. الحدث كيتسجل في
                      سجل التدقيق الثابت.
                    </p>
                    <Field label={`كتب اسم الحساب بالضبط: ${a.name}`}>
                      <input aria-label="تأكيد اسم الحساب للاسترجاع" className={authInputCls}
                        value={resetConfirmName} onChange={(e) => setResetConfirmName(e.target.value)}
                        placeholder={a.name} />
                    </Field>
                    <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border-2 border-[var(--border)] bg-[var(--surface)] px-4 text-lg font-bold text-[var(--text)]">
                      <input type="checkbox" aria-label="تحققت من هوية صاحب الحساب"
                        className="h-7 w-7 shrink-0 accent-[var(--accent)]"
                        checked={resetIdentity} onChange={(e) => setResetIdentity(e.target.checked)} />
                      تحققت من هوية صاحب الحساب
                    </label>
                    <button type="submit" className={primaryBtn}
                      disabled={act.isPending || !resetIdentity || resetConfirmName.trim() !== a.name}>
                      صايب كلمة سر مؤقتة
                    </button>
                  </form>
                )}
                {tempIssued?.accountId === a.id && (
                  <div className="mt-4 rounded-2xl bg-[var(--brass-bg)] p-4" role="status">
                    <p className="text-base font-bold text-[var(--text)]">
                      كلمة السر المؤقتة ديال {a.name} (كتبان غير دابا، وصلها ليه نيشان):
                    </p>
                    <p dir="ltr" className="mt-2 break-all rounded-xl bg-[var(--surface)] px-3 py-3 text-center text-2xl font-extrabold tracking-widest text-[var(--text)]">
                      {tempIssued.tempPassword}
                    </p>
                    <p className="mt-2 text-base text-[var(--dim)]">
                      كتسالي مع {new Date(tempIssued.expiresAt).toLocaleTimeString("fr-MA")}،
                      وكتخدم مرة وحدة. ملي يدخل بيها غادي يطلب منو يبدل كلمة السر.
                    </p>
                    <button type="button" className={`${ghostBtn} mt-3 w-full`}
                      onClick={() => setTempIssued(null)}>
                      وصلتها، سد
                    </button>
                  </div>
                )}

                {deleteId === a.id && (
                  <div className="mt-4 rounded-2xl bg-[var(--danger-bg)] p-4">
                    <p className="text-base font-bold text-[var(--danger)]">
                      غادي تحيد حساب {a.name} وخدمتو كاملة (الموكّلين والملفات والوثائق والمهام).
                      هادشي ما غاديش يقدر يرجع. إلا بغيتي غير تمنعو من الدخول، «وقف الحساب» كافية.
                    </p>
                    <div className="mt-3 flex gap-3">
                      <button type="button" className="flex min-h-12 flex-1 items-center justify-center rounded-xl bg-[var(--danger)] px-4 text-base font-bold text-white" disabled={act.isPending}
                        onClick={() => { run(() => api.adminDeleteAccount({ token, accountId: a.id }), `تحيد حساب ${a.name} وخدمتو.`); setDeleteId(null); }}>
                        أيه، حيد كلشي
                      </button>
                      <button type="button" className={`${ghostBtn} flex-1`} onClick={() => setDeleteId(null)}>
                        لا، خليه
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}

/** دخل بكلمة مؤقتة: تبديل إجباري قبل أي خدمة، مع تنبيه الاسترجاع. */
function MustChangePasswordScreen({ data, token }: { data: Data; token: string }) {
  const invalidate = useInvalidate();
  const [newPassword, setNewPassword] = useState("");
  const [err, setErr] = useState("");
  const noticeAt = data.account?.passwordNoticeAt;
  const save = useMutation({
    mutationFn: () => api.changeMyPassword({ token, currentPassword: "", newPassword }),
    onSuccess: () => invalidate(),
    onError: (e) => setErr(e.message),
  });
  return (
    <AuthShell title="بدل كلمة السر ديالك" sub="دخلتي بكلمة سر مؤقتة من الإدارة">
      <form
        className="mt-4 flex flex-col gap-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (newPassword.length < 8 || !/[A-Za-z\u0600-\u06FF]/.test(newPassword) || !/\d/.test(newPassword)) {
            return setErr("كلمة السر الجديدة خاصها تكون قوية: 8 على الأقل، فيهم حرف ورقم");
          }
          setErr("");
          save.mutate();
        }}
      >
        <p className="rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-bold text-[var(--text)]" role="alert">
          تبدلات كلمة السر ديالك
          {noticeAt ? ` نهار ${new Date(noticeAt).toLocaleString("fr-MA")}` : ""}
          {data.account?.passwordNoticeBy ? ` من عند ${data.account.passwordNoticeBy}` : " من الإدارة"}.
          إلا ما طلبتيهاش تواصل مع الإدارة نيشان.
        </p>
        <p className="text-base text-[var(--dim)]">
          كلمة السر المؤقتة سالات خدمتها. اختار كلمة سر جديدة ديالك بوحدك،
          وما غادي تبان حتى خدمة حتى تبدلها.
        </p>
        <Field label="كلمة السر الجديدة">
          <input type="password" aria-label="كلمة السر الجديدة" autoComplete="new-password" dir="ltr"
            className={`${authInputCls} text-left`} value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)} placeholder="••••••••" />
        </Field>
        <FormError msg={err} />
        <button type="submit" className={primaryBtn} disabled={save.isPending}>
          حفظ كلمة السر الجديدة وكمل
        </button>
      </form>
    </AuthShell>
  );
}

/** Own password change, shown in the settings page. */
function ChangePasswordCard({ token }: { token: string }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const save = useMutation({
    mutationFn: () => api.changeMyPassword({ token, currentPassword, newPassword }),
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setDone("تبدلات كلمة السر ديالك. الهواتف الأخرى اللي داخلين بحسابك تسد عليها.");
    },
    onError: (e) => setErr(e.message),
  });
  return (
    <details className="mb-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <summary className="flex min-h-12 cursor-pointer items-center gap-2 text-xl font-bold text-[var(--text)]">
        <Icon d={I.lock} /> بدل كلمة السر ديالي
      </summary>
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (!currentPassword) return setErr("دخل كلمة السر الحالية");
          if (newPassword.length < 8 || !/[A-Za-z\u0600-\u06FF]/.test(newPassword) || !/\d/.test(newPassword)) return setErr("كلمة السر الجديدة خاصها تكون قوية: 8 على الأقل، فيهم حرف ورقم");
          setErr(""); setDone("");
          save.mutate();
        }}
      >
        <Field label="كلمة السر الحالية">
          <input {...FIELDS.changeMyPassword.currentPassword} type="password" aria-label="كلمة السر الحالية" autoComplete="current-password" dir="ltr" className={`${authInputCls} text-left`} value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="••••" />
        </Field>
        <Field label="كلمة السر الجديدة">
          <input {...FIELDS.changeMyPassword.newPassword} type="password" aria-label="كلمة السر الجديدة" autoComplete="new-password" dir="ltr" className={`${authInputCls} text-left`} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="••••" />
        </Field>
        <FormError msg={err} />
        {done && (
          <p role="status" className="rounded-xl bg-[var(--ok-bg)] px-4 py-3 text-base font-semibold text-[var(--ok)]">
            {done}
          </p>
        )}
        <button type="submit" className={primaryBtn} disabled={save.isPending}>
          <Icon d={I.lock} /> بدل كلمة السر
        </button>
      </form>
    </details>
  );
}



/** الأتعاب: خاصة بمول المكتب وحدو. الكاتب ما كيشوفهاش أصلاً
 *  (المبالغ ما كترجعش في getAll)، وحتى إلا كان الحساب مفتوح
 *  قدامو، خاص رمز PIN خاص بالأتعاب باش تبان. الفتح كيبقى غير
 *  في الذاكرة وكيتصد ملي كتخرج من الإعدادات ولا كتبرك «سد». */
type FeeEntryT = FeeEntry;
const fmtMoney = (n: number) =>
  `${n.toLocaleString("fr-MA", { maximumFractionDigits: 2 })} درهم`;
function FeesCard({ data, token }: { data: Data; token: string }) {
  const invalidate = useInvalidate();
  const [pin, setPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [unlockedPin, setUnlockedPin] = useState("");
  const [entries, setEntries] = useState<FeeEntryT[] | null>(null);
  const [feesData, setFeesData] = useState<FeesData | null>(null);
  const [expCaseId, setExpCaseId] = useState("");
  const [expKind, setExpKind] = useState("الرسوم");
  const [expAmount, setExpAmount] = useState("");
  const [fundCaseId, setFundCaseId] = useState("");
  const [fundDir, setFundDir] = useState<"in" | "out">("in");
  const [fundAmount, setFundAmount] = useState("");
  const [enabled, setEnabled] = useState(data.feesEnabled);
  const [err, setErr] = useState("");
  const [caseId, setCaseId] = useState("");
  const [agreed, setAgreed] = useState("");
  const [payCaseId, setPayCaseId] = useState("");
  const [payDate, setPayDate] = useState(() => toKey(new Date()));
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "bank">("cash");
  const [payNote, setPayNote] = useState("");
  const unlocked = entries !== null && unlockedPin !== "";
  const lock = () => { setEntries(null); setFeesData(null); setUnlockedPin(""); setPin(""); };
  const run = async (fn: () => Promise<FeesData & { entries: FeeEntryT[] }>) => {
    setErr("");
    try { const r = await fn(); setEntries(r.entries); setFeesData(r); }
    catch (e) { setErr(e instanceof Error ? e.message : "وقع مشكل"); }
  };
  const totalRemaining = (entries ?? []).reduce(
    (sum, e) => sum + Math.max(0, e.agreed - e.payments.reduce((a, p) => a + p.amount, 0)), 0);
  const totalPaid = (entries ?? []).reduce(
    (sum, e) => sum + e.payments.reduce((a, p) => a + p.amount, 0), 0);
  const caseLabel = (id: number) => {
    const c = data.cases.find((x) => x.id === id);
    if (!c) return `ملف ${id}`;
    const client = data.clients.find((x) => x.id === c.clientId)?.name ?? "";
    return [client, c.subject, fullCaseNumber(c)].filter(Boolean).join(" — ");
  };
  const pinInput = (value: string, set: (v: string) => void, label: string) => (
    <input type="password" inputMode="numeric" autoComplete="off" dir="ltr"
      aria-label={label} placeholder="••••" maxLength={8}
      className={`${authInputCls} text-center tracking-[0.5em]`}
      value={value} onChange={(e) => set(e.target.value.replace(/\D/g, ""))} />
  );
  return (
    <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="text-xl font-bold text-[var(--text)]">الأتعاب</h2>
      <p className="mt-2 text-base leading-relaxed text-[var(--dim)]">
        خاصة بيك انت بوحدك: الكاتب والفريق ما كيشوفوهاش، وما كتبانش
        في رابط الموكّل ولا في جلسات الشهر. مقفولة برمز خاص بيها.
      </p>
      <FormError msg={err} />
      {!data.feesHasPin && !unlocked && (
        <form className="mt-3 flex flex-col gap-3" onSubmit={async (e: FormEvent) => {
          e.preventDefault();
          if (!/^\d{4,8}$/.test(newPin)) return setErr("الرمز خاصو يكون من 4 حتى 8 ديال الأرقام");
          setErr("");
          try {
            await api.feesSetup({ token, pin: newPin });
            setEnabled(true); setUnlockedPin(newPin); setNewPin("");
            const r = await api.feesUnlock({ token, pin: newPin });
            setEntries(r.entries); setFeesData(r); invalidate();
          } catch (ex) { setErr(ex instanceof Error ? ex.message : "وقع مشكل"); }
        }}>
          <Field label="اختار رمز الأتعاب (4 حتى 8 أرقام) باش تفعلها">
            {pinInput(newPin, setNewPin, "رمز الأتعاب الجديد")}
          </Field>
          <button type="submit" className={primaryBtn}><Icon d={I.lock} /> فعل الأتعاب</button>
        </form>
      )}
      {data.feesHasPin && !unlocked && (
        <form className="mt-3 flex flex-col gap-3" onSubmit={async (e: FormEvent) => {
          e.preventDefault(); setErr("");
          try {
            const r = await api.feesUnlock({ token, pin });
            setEnabled(r.enabled); setEntries(r.entries); setFeesData(r); setUnlockedPin(pin); setPin("");
          } catch (ex) { setErr(ex instanceof Error ? ex.message : "وقع مشكل"); }
        }}>
          <Field label="رمز الأتعاب">{pinInput(pin, setPin, "رمز الأتعاب")}</Field>
          <button type="submit" className={primaryBtn}><Icon d={I.lock} /> حل الأتعاب</button>
        </form>
      )}
      {unlocked && (
        <div className="mt-3 flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] p-1" role="group" aria-label="الأتعاب خدامة ولا مسدودة">
            {[true, false].map((on) => (
              <button key={String(on)} type="button" aria-pressed={enabled === on}
                className={`min-h-12 rounded-xl px-3 py-2 text-base font-bold ${enabled === on ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
                onClick={async () => {
                  try {
                    await api.feesSetEnabled({ token, pin: unlockedPin, enabled: on });
                    setEnabled(on); invalidate();
                  } catch (ex) { setErr(ex instanceof Error ? ex.message : "وقع مشكل"); }
                }}>{on ? "خدامة" : "مسدودة"}</button>
            ))}
          </div>
          {!enabled && (
            <p className="rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-bold text-[var(--text)]">
              الأتعاب مسدودة: ما تقدرش تزيد ولا تبدل حتى تعاود تشعلها. الأرقام اللي عندك باقيين محفوظين.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 text-center">
            <div className="rounded-2xl bg-[var(--surface-alt)] p-3">
              <p className="text-sm font-semibold text-[var(--dim)]">الباقي عند الموكّلين</p>
              <p className="text-xl font-extrabold text-[var(--text)]">{fmtMoney(totalRemaining)}</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface-alt)] p-3">
              <p className="text-sm font-semibold text-[var(--dim)]">مجموع اللي تخلص</p>
              <p className="text-xl font-extrabold text-[var(--text)]">{fmtMoney(totalPaid)}</p>
            </div>
          </div>
          {(entries ?? []).length === 0 && (
            <p className="text-base text-[var(--dim)]">ما كاينة حتى أتعاب مسجلة باقي. زيد أول ملف لتحت.</p>
          )}
          {(entries ?? []).map((entry) => {
            const paid = entry.payments.reduce((a, p) => a + p.amount, 0);
            const remaining = entry.agreed - paid;
            return (
              <div key={entry.id} className="rounded-2xl border border-[var(--border)] p-4">
                <p className="text-base font-bold text-[var(--text)]">{caseLabel(entry.caseId)}</p>
                <p className="mt-1 text-base text-[var(--dim)]">
                  المتفق عليها: <b className="text-[var(--text)]">{fmtMoney(entry.agreed)}</b>
                  {" · "}تخلص: <b className="text-[var(--text)]">{fmtMoney(paid)}</b>
                  {" · "}الباقي: <b className="text-[var(--text)]">{fmtMoney(Math.max(0, remaining))}</b>
                  {remaining < 0 ? ` (زايد ${fmtMoney(-remaining)})` : ""}
                </p>
                {entry.payments.map((pay) => (
                  <p key={pay.id} className="mt-1 flex items-center justify-between gap-2 text-base text-[var(--dim)]">
                    <span>{fmtDayShort.format(parseKey(pay.date))} · {fmtMoney(pay.amount)} · {pay.method === "cash" ? "كاش" : "بنك"}{pay.note ? ` · ${pay.note}` : ""}</span>
                    {enabled && (
                      <button type="button" aria-label="حيد هاد الدفعة" className="shrink-0 text-[var(--danger)]"
                        onClick={() => run(() => api.feesDeletePayment({ token, pin: unlockedPin, entryId: entry.id, paymentId: pay.id }))}>
                        <Icon d={I.trash} size={20} />
                      </button>
                    )}
                  </p>
                ))}
                {enabled && (
                  <button type="button" className="mt-2 text-base font-bold text-[var(--danger)]"
                    onClick={() => run(() => api.feesDeleteEntry({ token, pin: unlockedPin, entryId: entry.id }))}>
                    حيد أتعاب هاد الملف
                  </button>
                )}
              </div>
            );
          })}
          {enabled && (
            <>
              <form className="flex flex-col gap-3 rounded-2xl bg-[var(--surface-alt)] p-4" onSubmit={(e: FormEvent) => {
                e.preventDefault();
                if (!caseId) return setErr("اختار الملف");
                run(() => api.feesSaveEntry({ token, pin: unlockedPin, caseId: Number(caseId), agreed: Number(agreed.replace(",", ".")) }));
              }}>
                <p className="text-base font-bold text-[var(--text)]">الأتعاب المتفق عليها في ملف</p>
                <Field label="الملف">
                  <select aria-label="الملف" className={inputCls} value={caseId} onChange={(e) => setCaseId(e.target.value)}>
                    <option value="">اختار الملف…</option>
                    {data.cases.map((c) => <option key={c.id} value={c.id}>{caseLabel(c.id)}</option>)}
                  </select>
                </Field>
                <Field label="المبلغ المتفق عليه (درهم)">
                  <input type="number" inputMode="decimal" min="0" step="any" dir="ltr" aria-label="المبلغ المتفق عليه"
                    className={`${inputCls} text-left`} value={agreed} onChange={(e) => setAgreed(e.target.value)} placeholder="5000" />
                </Field>
                <button type="submit" className={primaryBtn}>سجل الأتعاب</button>
              </form>
              <form className="flex flex-col gap-3 rounded-2xl bg-[var(--surface-alt)] p-4" onSubmit={(e: FormEvent) => {
                e.preventDefault();
                if (!payCaseId) return setErr("اختار الملف اللي تخلص");
                run(async () => {
                  const r = await api.feesAddPayment({
                    token, pin: unlockedPin, caseId: Number(payCaseId), date: payDate,
                    amount: Number(payAmount.replace(",", ".")), method: payMethod, note: payNote,
                  });
                  setPayAmount(""); setPayNote("");
                  return r;
                });
              }}>
                <p className="text-base font-bold text-[var(--text)]">دفعة جديدة</p>
                <Field label="الملف">
                  <select aria-label="ملف الدفعة" className={inputCls} value={payCaseId} onChange={(e) => setPayCaseId(e.target.value)}>
                    <option value="">اختار الملف…</option>
                    {data.cases.map((c) => <option key={c.id} value={c.id}>{caseLabel(c.id)}</option>)}
                  </select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="التاريخ">
                    <input type="date" dir="ltr" aria-label="تاريخ الدفعة" className={`${inputCls} text-left`}
                      value={payDate} onChange={(e) => setPayDate(e.target.value)} />
                  </Field>
                  <Field label="المبلغ (درهم)">
                    <input type="number" inputMode="decimal" min="0" step="any" dir="ltr" aria-label="مبلغ الدفعة"
                      className={`${inputCls} text-left`} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} placeholder="2000" />
                  </Field>
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1" role="group" aria-label="كاش ولا بنك">
                  {([["cash", "كاش"], ["bank", "بنك"]] as const).map(([v, label]) => (
                    <button key={v} type="button" aria-pressed={payMethod === v}
                      className={`min-h-12 rounded-xl px-3 py-2 text-base font-bold ${payMethod === v ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
                      onClick={() => setPayMethod(v)}>{label}</button>
                  ))}
                </div>
                <Field label="ملاحظة (اختيارية)">
                  <input type="text" aria-label="ملاحظة الدفعة" className={inputCls} maxLength={200}
                    value={payNote} onChange={(e) => setPayNote(e.target.value)} placeholder="مثال: الدفعة الأولى" />
                </Field>
                <button type="submit" className={primaryBtn}>سجل الدفعة</button>
              </form>
            </>
          )}
          {feesData && enabled && (
            <>
              <div className="rounded-2xl bg-[var(--surface-alt)] p-4">
                <p className="text-lg font-bold text-[var(--text)]">تقرير الشهر</p>
                {(() => {
                  const month = toKey(new Date()).slice(0, 7);
                  const paid = (entries ?? []).flatMap((e) => e.payments).filter((x) => x.date.startsWith(month))
                    .reduce((a, x) => a + x.amount, 0);
                  const exp = feesData.expenses.filter((x) => x.date.startsWith(month))
                    .reduce((a, x) => a + x.amount, 0);
                  const fundIn = feesData.clientFunds.filter((x) => x.date.startsWith(month) && x.direction === "in")
                    .reduce((a, x) => a + x.amount, 0);
                  const fundOut = feesData.clientFunds.filter((x) => x.date.startsWith(month) && x.direction === "out")
                    .reduce((a, x) => a + x.amount, 0);
                  return (
                    <p className="mt-1 text-base leading-relaxed text-[var(--dim)]">
                      أتعاب تقبضات: <b className="text-[var(--text)]">{fmtMoney(paid)}</b> ·
                      مصاريف الملفات: <b className="text-[var(--text)]">{fmtMoney(exp)}</b><br />
                      فلوس الموكّلين (بوحدها، ما تتخلطش): دخلات {fmtMoney(fundIn)} · خرجات {fmtMoney(fundOut)} ·
                      الباقي عندك {fmtMoney(feesData.clientFunds.reduce((a, x) => a + (x.direction === "in" ? x.amount : -x.amount), 0))}
                    </p>
                  );
                })()}
              </div>

              <form className="flex flex-col gap-3 rounded-2xl bg-[var(--surface-alt)] p-4"
                onSubmit={(e) => { e.preventDefault(); run(async () => {
                  const r = await api.feesAddExpense({ token, pin: unlockedPin, caseId: Number(expCaseId),
                    date: toKey(new Date()), kind: expKind, amount: Number(expAmount.replace(",", ".")), note: "" });
                  setExpAmount(""); return r;
                }); }}>
                <p className="text-base font-bold text-[var(--text)]">مصروف ملف جديد (رسوم / مفوض / خبير)</p>
                <Field label="الملف">
                  <select aria-label="ملف المصروف" className={inputCls} value={expCaseId} onChange={(e) => setExpCaseId(e.target.value)}>
                    <option value="">اختار الملف…</option>
                    {data.cases.map((c) => <option key={c.id} value={c.id}>{caseLabel(c.id)}</option>)}
                  </select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="النوع">
                    <select aria-label="نوع المصروف" className={inputCls} value={expKind} onChange={(e) => setExpKind(e.target.value)}>
                      {["الرسوم", "المفوض القضائي", "الخبير", "أخرى"].map((k) => <option key={k} value={k}>{k}</option>)}
                    </select>
                  </Field>
                  <Field label="المبلغ (درهم)">
                    <input type="number" inputMode="decimal" min="0" step="any" dir="ltr" aria-label="مبلغ المصروف"
                      className={`${inputCls} text-left`} value={expAmount} onChange={(e) => setExpAmount(e.target.value)} />
                  </Field>
                </div>
                <button type="submit" className={primaryBtn}>سجل المصروف</button>
                {feesData.expenses.slice(-5).reverse().map((x) => (
                  <p key={x.id} className="flex items-center justify-between text-base text-[var(--dim)]">
                    <span>{x.kind} · {caseLabel(x.caseId)} · {x.date}</span>
                    <span className="flex items-center gap-2"><b className="text-[var(--text)]">{fmtMoney(x.amount)}</b>
                      <button type="button" aria-label="حيد المصروف" className="min-h-9 rounded-lg bg-[var(--danger-bg)] px-2 font-bold text-[var(--danger)]"
                        onClick={() => run(() => api.feesDeleteExpense({ token, pin: unlockedPin, id: x.id }))}>حيد</button></span>
                  </p>
                ))}
              </form>

              <form className="flex flex-col gap-3 rounded-2xl bg-[var(--surface-alt)] p-4"
                onSubmit={(e) => { e.preventDefault(); run(async () => {
                  const r = await api.feesAddClientFund({ token, pin: unlockedPin, caseId: Number(fundCaseId),
                    date: toKey(new Date()), direction: fundDir, amount: Number(fundAmount.replace(",", ".")), note: "" });
                  setFundAmount(""); return r;
                }); }}>
                <p className="text-base font-bold text-[var(--text)]">فلوس الموكّل (بوحدها، ما تتخلطش مع الأتعاب)</p>
                <Field label="الملف">
                  <select aria-label="ملف فلوس الموكّل" className={inputCls} value={fundCaseId} onChange={(e) => setFundCaseId(e.target.value)}>
                    <option value="">اختار الملف…</option>
                    {data.cases.map((c) => <option key={c.id} value={c.id}>{caseLabel(c.id)}</option>)}
                  </select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="الاتجاه">
                    <select aria-label="اتجاه فلوس الموكّل" className={inputCls} value={fundDir} onChange={(e) => setFundDir(e.target.value as "in" | "out")}>
                      <option value="in">خديناها من الموكّل</option>
                      <option value="out">صرفناها/رجعناها</option>
                    </select>
                  </Field>
                  <Field label="المبلغ (درهم)">
                    <input type="number" inputMode="decimal" min="0" step="any" dir="ltr" aria-label="مبلغ فلوس الموكّل"
                      className={`${inputCls} text-left`} value={fundAmount} onChange={(e) => setFundAmount(e.target.value)} />
                  </Field>
                </div>
                <button type="submit" className={primaryBtn}>سجل فلوس الموكّل</button>
                {feesData.clientFunds.slice(-5).reverse().map((x) => (
                  <p key={x.id} className="flex items-center justify-between text-base text-[var(--dim)]">
                    <span>{x.direction === "in" ? "دخلات" : "خرجات"} · {caseLabel(x.caseId)} · {x.date}</span>
                    <span className="flex items-center gap-2"><b className="text-[var(--text)]">{fmtMoney(x.amount)}</b>
                      <button type="button" aria-label="حيد فلوس الموكّل" className="min-h-9 rounded-lg bg-[var(--danger-bg)] px-2 font-bold text-[var(--danger)]"
                        onClick={() => run(() => api.feesDeleteClientFund({ token, pin: unlockedPin, id: x.id }))}>حيد</button></span>
                  </p>
                ))}
              </form>

              <button type="button" className={ghostBtn}
                onClick={async () => {
                  const rows = (entries ?? []).flatMap((e) => e.payments.map((pay) =>
                    `<tr><td>${escHtml(pay.date)}</td><td>${escHtml(caseLabel(e.caseId))}</td><td>${escHtml(fmtMoney(pay.amount))}</td><td>${pay.method === "cash" ? "كاش" : "بنك"}</td></tr>`)).join("");
                  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>توصيلات الأتعاب</title>`
                    + `<style>@page{size:A4;margin:12mm}body{font-family:sans-serif;color:#1b3a5c}h1{text-align:center}`
                    + `table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:8px;text-align:right}th{background:#1b3a5c;color:#fff}</style></head>`
                    + `<body><h1>توصيلات الأتعاب — ${escHtml(data.office?.ownerName ?? "")}</h1>`
                    + `<table><thead><tr><th>التاريخ</th><th>الملف</th><th>المبلغ</th><th>الطريقة</th></tr></thead><tbody>${rows}</tbody></table>`
                    + `<p>المجموع المقبوض: ${escHtml(fmtMoney(totalPaid))} · الباقي: ${escHtml(fmtMoney(totalRemaining))}</p>`
                    + `<script>window.onload=function(){window.print()}<\/script></body></html>`;
                  try { await reviewedPrintHtml("توصيلات-الأتعاب.html", html); } catch { /* */ }
                }}>
                <Icon d={I.printer} size={20} /> توصيلات الأتعاب للطباعة
              </button>
            </>
          )}
          <button type="button" className={ghostBtn} onClick={lock}>
            <Icon d={I.lock} size={20} /> سد الأتعاب
          </button>
        </div>
      )}
    </section>
  );
}

/** إعدادات تنبيهات الجلسات: خدامة في ابليكاسيو الهاتف، التنبيه
 *  كيوصل نهار قبل الجلسة وصباحها حتى إلا ما فتحتيش الابليكاسيو. */
function RemindersCard({ data }: { data: Data }) {
  const [st, setSt] = useState<ReminderSettings>(() => loadReminderSettings());
  const bridge = rawDalilBridge();
  const inApp = Boolean(bridge && typeof bridge.scheduleReminders === "function");
  const [perm, setPerm] = useState<string>(() => {
    try { return bridge?.notificationStatus?.() ?? ""; } catch { return ""; }
  });
  const update = (next: ReminderSettings) => {
    setSt(next);
    if (demoActive()) return; // إعدادات الديمو ما تمسش إعداداتك الحقيقية
    saveReminderSettings(next);
    syncReminders(data, next);
  };
  const hourOptions = Array.from({ length: 24 }, (_, h) => h);
  const toggleCls = (on: boolean) =>
    `min-h-12 flex-1 rounded-xl px-3 py-2 text-base font-bold ${on
      ? "bg-[var(--accent)] text-[var(--on-accent)]"
      : "text-[var(--dim)]"}`;
  return (
    <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="text-xl font-bold text-[var(--text)]">تنبيهات الجلسات</h2>
      <p className="mt-2 text-base leading-relaxed text-[var(--dim)]">
        التيليفون يفكرك قبل الجلسة: تنبيه نهار قبلها وتنبيه صباحها،
        حتى إلا نسيتي وما فتحتيش الابليكاسيو.
      </p>
      {!inApp && (
        <p className="mt-2 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-bold text-[var(--text)]">
          التنبيهات خدامة في ابليكاسيو الهاتف (النسخة 2.0 ولا أجدد)، ماشي في المتصفح.
        </p>
      )}
      {inApp && perm === "denied" && (
        <button
          type="button"
          className="mt-2 block w-full rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-bold text-[var(--text)]"
          onClick={() => {
            try { bridge?.requestNotificationPermission?.(); } catch { /* */ }
            window.setTimeout(() => {
              try { setPerm(bridge?.notificationStatus?.() ?? ""); } catch { /* */ }
            }, 1500);
          }}
        >
          الإشعارات مسدودة على الابليكاسيو — برك هنا وسمح بيها باش يوصلوك التنبيهات
        </button>
      )}
      <div className="mt-3 grid grid-cols-2 gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] p-1" role="group" aria-label="تنبيهات الجلسات">
        <button type="button" aria-pressed={st.enabled} className={toggleCls(st.enabled)}
          onClick={() => update({ ...st, enabled: true })}>خدامة</button>
        <button type="button" aria-pressed={!st.enabled} className={toggleCls(!st.enabled)}
          onClick={() => update({ ...st, enabled: false })}>مسدودة</button>
      </div>
      {st.enabled && (
        <div className="mt-4 flex flex-col gap-3 text-base text-[var(--text)]">
          <label className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2">
              <input type="checkbox" className="h-6 w-6" checked={st.dayBefore}
                onChange={(e) => update({ ...st, dayBefore: e.target.checked })} />
              نهار قبل الجلسة مع
            </span>
            <select aria-label="ساعة تنبيه نهار قبل" className="min-h-12 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] px-3 font-bold"
              value={st.dayBeforeHour} disabled={!st.dayBefore}
              onChange={(e) => update({ ...st, dayBeforeHour: Number(e.target.value) })}>
              {hourOptions.map((h) => <option key={h} value={h}>{pad(h)}:00</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2">
              <input type="checkbox" className="h-6 w-6" checked={st.morning}
                onChange={(e) => update({ ...st, morning: e.target.checked })} />
              صباح الجلسة مع
            </span>
            <select aria-label="ساعة تنبيه الصباح" className="min-h-12 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] px-3 font-bold"
              value={st.morningHour} disabled={!st.morning}
              onChange={(e) => update({ ...st, morningHour: Number(e.target.value) })}>
              {hourOptions.map((h) => <option key={h} value={h}>{pad(h)}:00</option>)}
            </select>
          </label>
        </div>
      )}
    </section>
  );
}


/* ---------- لايحة المحامي 2.3: الآجال / الإجراءات / الأصول / الأمان ---------- */
const DEADLINE_KINDS = ["استئناف", "تعرض", "نقض", "تقادم", "أخرى"];
const PROCEDURE_KINDS = ["التبليغ", "المفوض القضائي", "الخبرة", "التنفيذ", "أخرى"];

function DeadlineRow({ vp, d }: { vp: VP; d: Deadline }) {
  const invalidate = useInvalidate();
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState("");
  const c = vp.data.cases.find((x) => x.id === d.caseId);
  const client = c ? vp.data.clients.find((x) => x.id === c.clientId) : undefined;
  const tone = deadlineTone(d.date, d.time, d.done, d.handledAt);
  const overdue = tone === "red" && isPastDue(d.date, d.time);
  const isOwner = !!vp.data.office?.isOwner;
  const toggle = useMutation({
    mutationFn: () => api.toggleDeadline({ token: vp.token, id: d.id, done: !d.done }),
    onSuccess: invalidate,
    onError: (e) => setErr(e.message),
  });
  const handle = useMutation({
    mutationFn: (mode: "acknowledge" | "close") =>
      api.handleOverdue({ token: vp.token, kind: "deadline", sourceId: d.id, mode, note: "" }),
    onSuccess: invalidate,
    onError: (e) => setErr(e.message),
  });
  return (
    <div data-deadline-tone={tone}
      className={`rounded-2xl border-2 p-4 ${tone === "red" ? "border-[var(--danger)] bg-[var(--danger-bg)]"
        : tone === "orange" ? "border-orange-500 bg-orange-500/10"
        : tone === "green" ? "border-emerald-600 bg-emerald-500/10"
        : "border-[var(--border)] bg-[var(--surface)]"}`}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-lg font-bold text-[var(--text)]">
          أجل {d.kind} · {dayLabel(d.date, vp.today)} {fmtDayShort.format(parseKey(d.date))} {d.time}
        </p>
        <DeadlineBadge date={d.date} time={d.time} done={d.done} handledAt={d.handledAt} />
      </div>
      <button type="button" className="mt-1 block text-start text-base text-[var(--dim)]"
        onClick={() => c && vp.openCase(c.id)}>
        {client?.name ?? ""}{c ? ` · ${c.subject}` : ""}{c && fullCaseNumber(c) ? ` · ${fullCaseNumber(c)}` : ""}
      </button>
      {d.note && <p className="mt-1 text-base text-[var(--text)]">{d.note}</p>}
      {overdue && !isOwner && (
        <p className="mt-2 font-bold text-[var(--danger)]">
          هاد الأجل فات وباقي بالأحمر حتى يتعامل معاه الأستاذ بنفسو.
        </p>
      )}
      <FormError msg={err} />
      <div className="mt-2 flex flex-wrap gap-2">
        {(!overdue || isOwner) && (
          <button type="button" disabled={toggle.isPending}
            className={`min-h-11 rounded-xl px-4 text-base font-bold ${d.done ? "bg-[var(--surface-alt)] text-[var(--text)]" : "bg-[var(--ok)] text-white"}`}
            onClick={() => toggle.mutate()}>
            {d.done ? "رجع الأجل" : "تدار"}
          </button>
        )}
        {overdue && isOwner && (
          <>
            <button type="button" disabled={handle.isPending}
              className="min-h-11 rounded-xl bg-[var(--danger)] px-4 text-base font-extrabold text-white"
              onClick={() => handle.mutate("acknowledge")}>
              أنا الأستاذ، تعاملت معاه
            </button>
            <button type="button" disabled={handle.isPending}
              className="min-h-11 rounded-xl bg-[var(--ok)] px-4 text-base font-bold text-white"
              onClick={() => handle.mutate("close")}>
              تعاملت وسد الأجل
            </button>
          </>
        )}
        {vp.arrange && !d.done && (
          <button type="button" className="min-h-11 rounded-xl bg-[var(--surface-alt)] px-4 text-base font-bold text-[var(--text)]"
            onClick={() => setEditing(!editing)}>
            {editing ? "سد التعديل" : "بدل الأجل"}
          </button>
        )}
        {isOwner && vp.arrange && (
          <button type="button" className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
            onClick={() => vp.confirmDelete("تحيد هاد الأجل؟", (reason) =>
              api.deleteDeadline({ token: vp.token, id: d.id, reason }), true)}>
            <Icon d={I.trash} size={18} /> حيد
          </button>
        )}
      </div>
      {editing && (
        <div className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <DeadlineForm vp={vp} presetCaseId={d.caseId} existing={d} onClose={() => setEditing(false)} />
        </div>
      )}
    </div>
  );
}

function DeadlineForm({ vp, presetCaseId, existing, onClose }: {
  vp: VP; presetCaseId?: number; existing?: Deadline; onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const [caseId, setCaseId] = useState(existing ? String(existing.caseId)
    : presetCaseId ? String(presetCaseId) : vp.data.cases[0] ? String(vp.data.cases[0].id) : "");
  const [kind, setKind] = useState(existing?.kind ?? "استئناف");
  const [date, setDate] = useState(existing?.date ?? "");
  const [time, setTime] = useState(existing?.time ?? "");
  const [note, setNote] = useState(existing?.note ?? "");
  const [confirmed, setConfirmed] = useState(!!existing);
  const [changeReason, setChangeReason] = useState("");
  const [confirmedPast, setConfirmedPast] = useState(false);
  const [err, setErr] = useState("");
  const dateTimeChanged = !!existing && (existing.date !== date || existing.time !== time);
  const save = useMutation({
    mutationFn: () => api.saveDeadline({
      token: vp.token, id: existing?.id ?? null, caseId: Number(caseId), kind, date, time,
      note, confirmed, changeReason: changeReason.trim(), confirmedPast,
    }),
    onSuccess: () => { invalidate(); onClose(); },
    onError: (e) => setErr(e.message),
  });
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault();
      if (!caseId) return setErr("اختار الملف");
      if (!date) return setErr("دخل تاريخ الأجل بنفسك");
      if (!time) return setErr("الأجل خاصو ساعة واضحة مع التاريخ");
      if (!confirmed) return setErr("خاص المحامي يأكد التاريخ بنفسو");
      if (dateTimeChanged && !changeReason.trim())
        return setErr("تبديل الأجل خاصو سبب يتسجل في سجل التغييرات");
      if (isPastDue(date, time) && !confirmedPast)
        return setErr("تنبيه: هاد الأجل فايت ديجا — علم «عارف أنه فايت» إلا متأكد");
      save.mutate();
    }}>
      <p className="rounded-2xl bg-[var(--danger-bg)] px-4 py-3 font-bold text-[var(--danger)]">
        الأجل أخطر حاجة: التطبيق ما كيحسب حتى تاريخ بوحدو. المحامي هو اللي يدخل التاريخ والساعة ويأكدهم،
        والتنبيه كيوصل قبل سيمانة، قبل 48 ساعة، وقبل 24 ساعة.
      </p>
      <Field label="الملف *">
        <select aria-label="ملف الأجل" className={inputCls} value={caseId} onChange={(e) => setCaseId(e.target.value)}>
          {activeCases(vp.data).map((c) => {
            const cl = vp.data.clients.find((x) => x.id === c.clientId);
            return <option key={c.id} value={c.id}>{cl?.name ?? ""} — {c.subject}</option>;
          })}
        </select>
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label="نوع الأجل">
          <select aria-label="نوع الأجل" className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>
            {DEADLINE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </Field>
        <Field label="تاريخ الأجل *">
          <input aria-label="تاريخ الأجل" type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="ساعة الأجل *">
          <input aria-label="ساعة الأجل" type="time" className={inputCls} value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
      </div>
      {date && <DeadlineBadge date={date} time={time} prefix="الأجل" />}
      {dateTimeChanged && (
        <Field label="علاش تبدل الأجل؟ * (يتسجل في سجل التغييرات: شكون، إمتى، وعلاش)">
          <input aria-label="سبب تبديل الأجل" className={inputCls} value={changeReason}
            onChange={(e) => setChangeReason(e.target.value)} placeholder="مثال: تأجل بقرار المحكمة" />
        </Field>
      )}
      {isPastDue(date, time) && (
        <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl bg-[var(--danger-bg)] px-4 text-lg font-bold text-[var(--danger)]">
          <input type="checkbox" className="h-7 w-7" checked={confirmedPast} onChange={(e) => setConfirmedPast(e.target.checked)} />
          تنبيه: هاد الأجل فايت ديجا — عارف أنه فايت وبغيت نسجلو
        </label>
      )}
      <Field label="ملاحظة">
        <input aria-label="ملاحظة الأجل" className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: آخر نهار للاستئناف من تاريخ التبليغ" />
      </Field>
      <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl bg-[var(--surface)] px-4 text-lg font-bold text-[var(--text)]">
        <input type="checkbox" className="h-7 w-7 accent-[var(--danger)]" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        أنا المحامي، أكدت هاد التاريخ والساعة بنفسي
      </label>
      <FormError msg={err} />
      <button type="submit" className={primaryBtn} disabled={save.isPending}>
        {existing ? "حفظ تبديل الأجل" : "زيد الأجل"}
      </button>
    </form>
  );
}

/* مركز التنبيهات + إذن الإشعارات (Web Push في المتصفح/PWA،
   تنبيهات محلية في الـAPK، وFCM من بعد إلا تصايب Firebase). */
function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
function NotificationsCard({ vp }: { vp: VP }) {
  const invalidate = useInvalidate();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const notifications = vp.data.notifications || [];
  const unread = notifications.filter((n) => !n.readAt);
  const inApp = Boolean(rawDalilBridge());
  const markRead = useMutation({
    mutationFn: () => api.markNotificationsRead({ token: vp.token }),
    onSuccess: invalidate,
  });
  const enablePush = async () => {
    setBusy(true); setMsg("");
    try {
      if (demoActive()) {
        await api.pushSubscribe({ token: vp.token, endpoint: "demo-local", keys: {}, userAgent: "demo" });
        invalidate();
        setMsg("تفعلات الإشعارات في الديمو، وزدنا ليك تنبيه مثال في مركز التنبيهات باش تشوف كيفاش كيبان. في حسابك الحقيقي التنبيه كيوصلك قبل سيمانة، قبل 48 ساعة، وقبل 24 ساعة.");
        return;
      }
      if (inApp) {
        try { rawDalilBridge()?.requestNotificationPermission?.(); } catch { /* */ }
        setMsg("في الـAPK التنبيهات محلية من التيليفون (قبل سيمانة، نهار قبل، وصباح الأجل) وخدامه والتطبيق مسدود. الدفع من السيرفر للـAPK خاصو Firebase (FCM) يتصايب من بعد.");
        return;
      }
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        setMsg("هاد المتصفح ما كيدعمش إشعارات Push. ثبت التطبيق في الشاشة الرئيسية ولا جرب Chrome.");
        return;
      }
      const cfg = await api.pushConfig({ token: vp.token });
      if (!cfg.configured || !cfg.publicKey) {
        setMsg("إشعارات Push باقي ما تضبطاتش في السيرفر (مفاتيح VAPID). التنبيهات داخل التطبيق خدامة، وفاش تضبط غادي توصلك حتى والتطبيق مسدود.");
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setMsg("ما سمحتيش بالإشعارات. إلا بغيتي التنبيه يوصلك والتطبيق مسدود، سمح بيها من إعدادات المتصفح.");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) as BufferSource,
      });
      const json = sub.toJSON();
      await api.pushSubscribe({
        token: vp.token, provider: "webpush", endpoint: sub.endpoint,
        keys: json.keys || {}, userAgent: navigator.userAgent,
      });
      setMsg("صافي، الإشعارات خدامة: غادي يوصلك التنبيه قبل سيمانة، قبل 48 ساعة، وقبل 24 ساعة، حتى والتطبيق مسدود.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "وقع مشكل في تفعيل الإشعارات");
    } finally { setBusy(false); }
  };
  return (
    <section className="mt-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-[var(--text)]">
          مركز التنبيهات{unread.length ? ` (${unread.length} جديد)` : ""}
        </h2>
        {unread.length > 0 && (
          <button type="button" disabled={markRead.isPending}
            className="min-h-11 rounded-xl bg-[var(--surface-alt)] px-4 font-bold text-[var(--text)]"
            onClick={() => markRead.mutate()}>
            علم الكل تقرا
          </button>
        )}
      </div>
      <p className="mt-1 text-base text-[var(--dim)]">
        التنبيهات على 3 مراحل: قبل الأجل بسيمانة، قبل 48 ساعة، وقبل 24 ساعة.
        كتوصل للأستاذ، وللكاتب إلا كان الملف ولا المهمة مسندة ليه.
      </p>
      <button type="button" disabled={busy} onClick={enablePush}
        className={`${primaryBtn} mt-3 w-full`}>
        <Icon d={I.bell} /> فعل الإشعارات باش توصلك والتطبيق مسدود
      </button>
      {msg && <p className="mt-2 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 font-semibold text-[var(--text)]">{msg}</p>}
      {notifications.length === 0 ? (
        <p className="mt-3 text-base text-[var(--dim)]">ما كاين حتى تنبيه حتى دابا.</p>
      ) : (
        <div className="mt-3 flex flex-col gap-2">
          {notifications.slice(0, 30).map((n) => (
            <button key={n.id} type="button"
              onClick={() => { if (n.caseId) vp.openCase(n.caseId); }}
              className={`rounded-2xl border p-3 text-start ${n.stage === "overdue" || n.stage === "24h"
                ? "border-[var(--danger)] bg-[var(--danger-bg)]"
                : n.stage === "48h" ? "border-orange-500 bg-orange-500/10"
                : "border-emerald-600 bg-emerald-500/10"} ${n.readAt ? "opacity-70" : ""}`}>
              <span className="block font-extrabold text-[var(--text)]">
                {n.readAt ? "" : "جديد · "}{n.title}
              </span>
              <span className="block text-base text-[var(--dim)]">{n.body}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function DeadlinesView({ vp }: { vp: VP }) {
  const [showForm, setShowForm] = useState(false);
  const list = [...(vp.data.deadlines || [])].sort((a, b) =>
    Number(a.done || !!a.handledAt) - Number(b.done || !!b.handledAt) ||
    dueMsOf(a.date, a.time) - dueMsOf(b.date, b.time));
  const open = list.filter((d) => !d.done && !d.handledAt);
  const overdue = open.filter((d) => isPastDue(d.date, d.time));
  return (
    <div>
      <h1 className="text-3xl font-bold text-[var(--text)]">الآجال والتنبيهات</h1>
      <p className="mt-2 text-lg text-[var(--dim)]">
        الاستئناف، التعرض، النقض، التقادم — بالتاريخ والساعة.
        أخضر باقي الوقت، برتقالي بقات 48 ساعة، أحمر بقات 24 ساعة ولا فات.
      </p>
      <ViewModeNotice vp={vp} />
      <NotificationsCard vp={vp} />
      {overdue.length > 0 && (
        <p className="mt-4 rounded-3xl border-2 border-[var(--danger)] bg-[var(--danger-bg)] px-5 py-4 text-lg font-extrabold text-[var(--danger)]">
          كاين {overdue.length} أجل فات وباقي بالأحمر حتى يتعامل معاه الأستاذ بنفسو.
        </p>
      )}
      {vp.arrange && (
        <button type="button" className={`${primaryBtn} mt-4`} onClick={() => setShowForm(!showForm)}>
          {showForm ? "سد" : "+ زيد أجل"}
        </button>
      )}
      {showForm && (
        <div className="mt-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <DeadlineForm vp={vp} onClose={() => setShowForm(false)} />
        </div>
      )}
      <SectionTitle>آجال باقية ({open.length})</SectionTitle>
      {open.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
          ما كاين حتى أجل باقي. ملي يكون عندك أجل، زيدو هنا بالتاريخ والساعة وبتأكيدك.
        </p>
      ) : (
        <div className="flex flex-col gap-3">{open.map((d) => <DeadlineRow key={d.id} vp={vp} d={d} />)}</div>
      )}
      {list.some((d) => d.done || d.handledAt) && (
        <>
          <SectionTitle>آجال تدارت / تعامل معاها الأستاذ</SectionTitle>
          <div className="flex flex-col gap-3">
            {list.filter((d) => d.done || d.handledAt).map((d) => <DeadlineRow key={d.id} vp={vp} d={d} />)}
          </div>
        </>
      )}
    </div>
  );
}

function SignaturePad({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [drawing, setDrawing] = useState(false);
  return (
    <div>
      <canvas width={600} height={200} aria-label="بلاصة التوقيع"
        className="h-36 w-full touch-none rounded-2xl border-2 border-dashed border-[var(--border)] bg-white"
        ref={(cv) => {
          if (cv && value && !cv.dataset.loaded) {
            cv.dataset.loaded = "1";
            const img = new Image();
            img.onload = () => cv.getContext("2d")?.drawImage(img, 0, 0, 600, 200);
            img.src = value;
          }
        }}
        onPointerDown={(e) => {
          const cv = e.currentTarget; const ctx = cv.getContext("2d"); if (!ctx) return;
          const r = cv.getBoundingClientRect();
          ctx.strokeStyle = "#1b3a5c"; ctx.lineWidth = 3; ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo((e.clientX - r.left) * (600 / r.width), (e.clientY - r.top) * (200 / r.height));
          setDrawing(true); cv.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drawing) return;
          const cv = e.currentTarget; const ctx = cv.getContext("2d"); if (!ctx) return;
          const r = cv.getBoundingClientRect();
          ctx.lineTo((e.clientX - r.left) * (600 / r.width), (e.clientY - r.top) * (200 / r.height));
          ctx.stroke();
        }}
        onPointerUp={(e) => { setDrawing(false); onChange(e.currentTarget.toDataURL("image/png")); }}
      />
      <div className="mt-2 flex items-center justify-between">
        <span className="text-base text-[var(--dim)]">وقع بصبعك هنا، ولا خليها خاوية وصور التوقيع الورقي</span>
        {value && (
          <button type="button" className="min-h-11 rounded-xl bg-[var(--surface-alt)] px-4 font-bold text-[var(--text)]"
            onClick={() => onChange("")}>مسح التوقيع</button>
        )}
      </div>
    </div>
  );
}

/** داخل الملف: الآجال + الإجراءات + الأصول */
function CaseExtras({ vp, caseRow, client }: { vp: VP; caseRow: CaseRow; client?: Client }) {
  const invalidate = useInvalidate();
  const [showDeadline, setShowDeadline] = useState(false);
  const [procKind, setProcKind] = useState("التبليغ");
  const [procDate, setProcDate] = useState(vp.today);
  const [procStatus, setProcStatus] = useState("جارية");
  const [procNote, setProcNote] = useState("");
  const [origTitle, setOrigTitle] = useState("");
  const [origDir, setOrigDir] = useState<"received" | "returned">("received");
  const [origDate, setOrigDate] = useState(vp.today);
  const [signature, setSignature] = useState("");
  const [err, setErr] = useState("");
  const deadlines = (vp.data.deadlines || []).filter((d) => d.caseId === caseRow.id);
  const procedures = (vp.data.procedures || []).filter((d) => d.caseId === caseRow.id);
  const originals = (vp.data.originals || []).filter((d) => d.caseId === caseRow.id || (client && d.clientId === client.id && !d.caseId));
  const run = async (fn: () => Promise<unknown>) => {
    setErr("");
    try { await fn(); invalidate(); } catch (e) { setErr(e instanceof Error ? e.message : "وقع مشكل"); }
  };
  return (
    <>
      <SectionTitle action={vp.arrange ? <AddButton label="أجل" onClick={() => setShowDeadline(!showDeadline)} /> : undefined}>
        الآجال
      </SectionTitle>
      {showDeadline && (
        <div className="mb-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <DeadlineForm vp={vp} presetCaseId={caseRow.id} onClose={() => setShowDeadline(false)} />
        </div>
      )}
      {deadlines.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-4 text-center text-base text-[var(--dim)]">ما كاين حتى أجل مسجل لهاد الملف.</p>
      ) : (
        <div className="flex flex-col gap-3">{deadlines.map((d) => <DeadlineRow key={d.id} vp={vp} d={d} />)}</div>
      )}

      <SectionTitle>الإجراءات</SectionTitle>
      {procedures.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-4 text-center text-base text-[var(--dim)]">
          التبليغ، المفوض القضائي، الخبرة، التنفيذ — كل واحد بتاريخو وحالتو.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {procedures.map((pr) => (
            <div key={pr.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-lg font-bold text-[var(--text)]">{pr.kind}{pr.date ? ` · ${fmtDayShort.format(parseKey(pr.date))}` : ""}</p>
                <Badge tone={pr.status === "سالات" ? "ok" : pr.status === "جارية" ? "brass" : "dim"}>{pr.status}</Badge>
              </div>
              {pr.note && <p className="mt-1 text-base text-[var(--dim)]">{pr.note}</p>}
              {vp.arrange && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {["كتتسنى", "جارية", "سالات"].map((st) => (
                    <button key={st} type="button" aria-pressed={pr.status === st}
                      className={`min-h-11 rounded-xl px-3 text-base font-bold ${pr.status === st ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface-alt)] text-[var(--text)]"}`}
                      onClick={() => run(() => api.saveProcedure({ token: vp.token, id: pr.id, caseId: pr.caseId, kind: pr.kind, date: pr.date, status: st, note: pr.note }))}>
                      {st}
                    </button>
                  ))}
                  <button type="button" aria-label="حيد الإجراء"
                    className="flex min-h-11 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-3 text-base font-bold text-[var(--danger)]"
                    onClick={() => vp.confirmDelete("تحيد هاد الإجراء؟", () => api.deleteProcedure({ token: vp.token, id: pr.id }))}>
                    <Icon d={I.trash} size={18} />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {vp.arrange && (
        <form className="mt-3 flex flex-col gap-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4"
          onSubmit={(e) => { e.preventDefault(); run(async () => {
            await api.saveProcedure({ token: vp.token, id: null, caseId: caseRow.id, kind: procKind, date: procDate, status: procStatus, note: procNote });
            setProcNote("");
          }); }}>
          <div className="grid grid-cols-3 gap-2">
            <Field label="الإجراء">
              <select aria-label="نوع الإجراء" className={inputCls} value={procKind} onChange={(e) => setProcKind(e.target.value)}>
                {PROCEDURE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Field>
            <Field label="التاريخ">
              <input aria-label="تاريخ الإجراء" type="date" className={inputCls} value={procDate} onChange={(e) => setProcDate(e.target.value)} />
            </Field>
            <Field label="الحالة">
              <select aria-label="حالة الإجراء" className={inputCls} value={procStatus} onChange={(e) => setProcStatus(e.target.value)}>
                {["كتتسنى", "جارية", "سالات"].map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Field>
          </div>
          <Field label="ملاحظة">
            <input aria-label="ملاحظة الإجراء" className={inputCls} value={procNote} onChange={(e) => setProcNote(e.target.value)} />
          </Field>
          <button type="submit" className={primaryBtn}>زيد الإجراء</button>
        </form>
      )}

      <SectionTitle>الأصول (شنو خدينا / شنو رجعنا)</SectionTitle>
      {originals.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-4 text-center text-base text-[var(--dim)]">
          سجل الأصول اللي خديتي من الموكّل واللي رجعتي ليه، بالتوقيع.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {originals.map((o) => (
            <div key={o.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-lg font-bold text-[var(--text)]">{o.title}</p>
                <Badge tone={o.direction === "received" ? "brass" : "ok"}>
                  {o.direction === "received" ? "خديناه من الموكّل" : "رجعناه للموكّل"}
                </Badge>
              </div>
              <p className="mt-1 text-base text-[var(--dim)]">{o.date ? fmtDayShort.format(parseKey(o.date)) : ""}{o.note ? ` · ${o.note}` : ""}</p>
              {o.signature && <img src={o.signature} alt="توقيع الموكّل" className="mt-2 h-20 rounded-xl border border-[var(--border)] bg-white object-contain" />}
              {vp.arrange && vp.data.office?.isOwner && (
                <button type="button" className="mt-2 flex min-h-11 items-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
                  onClick={() => vp.confirmDelete("تحيد هاد الأصل من السجل؟", () => api.deleteOriginal({ token: vp.token, id: o.id }))}>
                  <Icon d={I.trash} size={18} /> حيد
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {vp.arrange && client && (
        <form className="mt-3 flex flex-col gap-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4"
          onSubmit={(e) => { e.preventDefault(); run(async () => {
            await api.saveOriginal({ token: vp.token, id: null, clientId: client.id, caseId: caseRow.id,
              title: origTitle.trim(), direction: origDir, date: origDate, signature, note: "" });
            setOrigTitle(""); setSignature("");
          }); }}>
          <Field label="الأصل *">
            <input aria-label="اسم الأصل" className={inputCls} value={origTitle} onChange={(e) => setOrigTitle(e.target.value)} placeholder="مثال: أصل عقد الكراء" />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="الاتجاه">
              <select aria-label="اتجاه الأصل" className={inputCls} value={origDir} onChange={(e) => setOrigDir(e.target.value as "received" | "returned")}>
                <option value="received">خديناه من الموكّل</option>
                <option value="returned">رجعناه للموكّل</option>
              </select>
            </Field>
            <Field label="التاريخ">
              <input aria-label="تاريخ الأصل" type="date" className={inputCls} value={origDate} onChange={(e) => setOrigDate(e.target.value)} />
            </Field>
          </div>
          <Field label="توقيع الموكّل">
            <SignaturePad value={signature} onChange={setSignature} />
          </Field>
          <FormError msg={err} />
          <button type="submit" className={primaryBtn} disabled={!origTitle.trim()}>سجل الأصل</button>
        </form>
      )}
    </>
  );
}


/** هوية المكتب: إضافة مدفوعة 1000 درهم، كتتفعل بكود من مول التطبيق. */
function OfficeIdentityCard({ data, token }: { data: Data; token: string }) {
  const invalidate = useInvalidate();
  const idn = data.officeIdentity ?? { name: "", logo: "", unlocked: false };
  const [name, setName] = useState(idn.name);
  const [logo, setLogo] = useState<string | undefined>(undefined);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const run = async (fn: () => Promise<void>) => {
    setErr(""); setDone("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "وقع مشكل"); }
  };
  const previewLogo = logo === undefined ? idn.logo : logo;
  return (
    <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="text-xl font-bold text-[var(--text)]">هوية المكتب {idn.unlocked ? "— مفعلة" : "— إضافة مدفوعة"}</h2>
      <p className="mt-1 text-base text-[var(--dim)]">
        سميت مكتبك واللوغو ديالك كيبانو في التطبيق، في الوثائق المطبوعة،
        وفي صفحة الموكّل. الثمن 1000 درهم مرة وحدة، والتفعيل بكود كيعطيه
        ليك مول التطبيق من بعد الخلاص.
      </p>
      <div className="mt-3 flex items-center gap-3 rounded-2xl bg-[var(--surface-alt)] px-4 py-3">
        <img src={previewLogo || "/logo-baron-law.png"} alt="" className="h-14 w-14 shrink-0 object-contain" />
        <div className="min-w-0">
          <p className="truncate text-lg font-extrabold text-[var(--text)]">
            {idn.unlocked ? (name.trim() || "مكتبك") : "مكتب مثال — للتجربة"}
          </p>
          <p className="text-sm font-semibold text-[var(--dim)]">
            {idn.unlocked ? "هكا غادي تبان الهوية ديالك" : "معاينة مثال: هكا غادي تبان سميت مكتبك ولوغوك"}
          </p>
        </div>
      </div>
      <FormError msg={err} />
      {done && <p role="status" className="mt-2 rounded-xl bg-[var(--ok-bg)] px-4 py-3 font-semibold text-[var(--ok)]">{done}</p>}
      {!idn.unlocked ? (
        <div className="mt-3 flex flex-col gap-3">
          <Field label="كود تفعيل الهوية">
            <input aria-label="كود تفعيل هوية المكتب" dir="ltr" className={`${authInputCls} text-center tracking-widest`}
              value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ID-XXXXXX-XXXXXX" />
          </Field>
          <button type="button" className={primaryBtn} disabled={code.trim().length < 4}
            onClick={() => run(async () => {
              await api.redeemIdentityCode({ token, code: code.trim() });
              setCode(""); setDone("تفعلات هوية المكتب، دابا دخل سميت مكتبك واللوغو."); invalidate();
            })}>فعل هوية المكتب</button>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <Field label="سميت المكتب">
            <input aria-label="سميت المكتب" className={inputCls} maxLength={80}
              value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: مكتب الأستاذ محمد العلوي للمحاماة" />
          </Field>
          <label className="flex min-h-12 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] px-5 font-bold text-[var(--text)]">
            اختار اللوغو (PNG ولا JPEG ولا WebP)
            <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" aria-label="لوغو المكتب"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                run(async () => {
                  const prepared = await prepareUpload(f);
                  setLogo(`data:${prepared.mimeType};base64,${prepared.dataBase64}`);
                  setDone("اللوغو واجد، ضغط «حفظ الهوية» باش يتسجل.");
                });
              }} />
          </label>
          {previewLogo && (
            <button type="button" className={ghostBtn} onClick={() => setLogo("")}>حيد اللوغو ورجع للوغو BARON</button>
          )}
          <button type="button" className={primaryBtn}
            onClick={() => run(async () => {
              await api.setOfficeIdentity({ token, name: name.trim(), ...(logo !== undefined ? { logo } : {}) });
              setLogo(undefined); setDone("تسجلات هوية المكتب."); invalidate();
            })}>حفظ الهوية</button>
        </div>
      )}
    </section>
  );
}


/** بوابة الموكّل: QR خاص بالمكتب، الموكّل كيتسجل بالسمية كيف في
 *  لاكارط ناسيونال + الرقم، والمحامي كيوافق بنفسو عاد يبان الملف. */
function QrImage({ text }: { text: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    try {
      const make = (window as unknown as { qrcode?: (t: number, e: string) => {
        addData: (s: string) => void; make: () => void;
        createSvgTag: (o: { cellSize: number; margin: number; scalable: boolean }) => string;
      } }).qrcode;
      if (!make) return;
      const qr = make(0, "M");
      qr.addData(text);
      qr.make();
      setSvg(qr.createSvgTag({ cellSize: 6, margin: 12, scalable: true }));
    } catch { setSvg(""); }
  }, [text]);
  if (!svg) return <p className="text-center text-base text-[var(--dim)]" dir="ltr">{text}</p>;
  return (
    <div aria-label="QR بوابة الموكّل" className="mx-auto w-56 max-w-full rounded-2xl bg-white p-2 [&>svg]:h-auto [&>svg]:w-full"
      dangerouslySetInnerHTML={{ __html: svg }} />
  );
}

function ClientPortalCard({ data, token }: { data: Data; token: string }) {
  const invalidate = useInvalidate();
  const [code, setCode] = useState("");
  const [requests, setRequests] = useState<PortalRequest[]>([]);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const load = async () => {
    const r = await api.portalRequests({ token });
    setRequests(r.requests);
  };
  useEffect(() => { load().catch(() => {}); /* eslint-disable-next-line */ }, []);
  const run = async (fn: () => Promise<void>) => {
    setErr(""); setDone("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "وقع مشكل"); }
  };
  const link = code ? `${window.location.origin}/client?office=${encodeURIComponent(code)}` : "";
  const pending = requests.filter((r) => r.status === "pending");
  const approved = requests.filter((r) => r.status === "approved");
  return (
    <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="text-xl font-bold text-[var(--text)]">
        بوابة الموكّل {data.clientPortal?.pendingCount ? `— ${data.clientPortal.pendingCount} طلب كيتسنى الموافقة` : ""}
      </h2>
      <p className="mt-1 text-base text-[var(--dim)]">
        وري الموكّل هاد QR: غادي يأنسطالي التطبيق ويدير حساب بسميتو كيف ما هي
        في لاكارط ناسيونال وبرقم التيليفون ديالو. ما غادي يشوف حتى حاجة حتى
        توافق انت بنفسك، ومن بعد كيشوف غير ملفو: الجلسة الجاية، الحالة،
        والوثائق المطلوبة. الأتعاب والملاحظات الداخلية ما كيبانوش ليه أبداً.
      </p>
      <div className="mt-3 flex items-center gap-3 rounded-2xl bg-[var(--surface-alt)] px-4 py-3">
        <img src={data.officeIdentity?.logo || "/logo-baron-law.png"} alt="" className="h-14 w-14 shrink-0 object-contain" />
        <div className="min-w-0">
          <p className="truncate text-lg font-extrabold text-[var(--text)]">موكّل مثال — للتجربة</p>
          <p className="text-sm font-semibold text-[var(--dim)]">معاينة مثال: هكا غادي يبان ملفو عند الموكّل من بعد موافقتك</p>
        </div>
      </div>
      <FormError msg={err} />
      {done && <p role="status" className="mt-2 rounded-xl bg-[var(--ok-bg)] px-4 py-3 font-semibold text-[var(--ok)]">{done}</p>}
      <button type="button" className={`${primaryBtn} mt-3`} onClick={() => run(async () => {
        const r = await api.portalGenerateCode({ token });
        setCode(r.code);
        setDone(data.clientPortal?.enabled
          ? "تصايب QR جديد، القديم ما بقاش خدام. الموكّلين اللي وافقتي عليهم قبل ما كيتبدل عليهم والو."
          : "تصايب QR ديال مكتبك، وريه للموكّل يصورو.");
        invalidate();
      })}>
        {data.clientPortal?.enabled ? "بدل QR ديال بوابة الموكّل" : "صايب QR ديال بوابة الموكّل"}
      </button>
      {link && (
        <div className="mt-4 flex flex-col gap-3">
          <QrImage text={link} />
          <p className="break-all text-center text-sm font-semibold text-[var(--dim)]" dir="ltr">{link}</p>
          <div className="flex gap-2">
            <button type="button" className={`${ghostBtn} flex-1`} onClick={() => {
              navigator.clipboard?.writeText(link).catch(() => {});
              setDone("تنسخ رابط بوابة الموكّل.");
            }}>نسخ الرابط</button>
            <a className={`${ghostBtn} flex-1`} target="_blank" rel="noreferrer"
              href={`https://wa.me/?text=${encodeURIComponent(`السلام، باش تبع ملفك عند المكتب، دخل من هاد الرابط ودير حساب بسميتك كيف ما هي في لاكارط ناسيونال وبرقم التيليفون ديالك: ${link}`)}`}>
              صيفط في واتساب
            </a>
          </div>
        </div>
      )}
      {pending.length > 0 && (
        <div className="mt-5">
          <h3 className="text-lg font-bold text-[var(--text)]">طلبات كيتسناو موافقتك</h3>
          <p className="mt-1 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-semibold text-[var(--text)]">
            قبل ما توافق، تأكد بنفسك بلي هاد الشخص هو الموكّل ديالك (شفتيه ولا عيطتي ليه في الرقم المعروف عندك).
          </p>
          <div className="mt-3 flex flex-col gap-3">
            {pending.map((r) => (
              <div key={r.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] p-4">
                <p className="text-lg font-extrabold text-[var(--text)]">{r.portalName}</p>
                <p className="text-base text-[var(--dim)]" dir="ltr">{r.portalPhone}</p>
                <p className="mt-1 text-base text-[var(--text)]">
                  تطابق مع موكّل عندك: <b>{r.clientName}</b>
                  {r.cases.length ? ` — ${r.cases.map((c) => c.subject || c.caseNumber).join("، ")}` : " — بلا ملف دابا"}
                </p>
                <div className="mt-3 flex gap-2">
                  <button type="button" className={`${primaryBtn} flex-1`} onClick={() => run(async () => {
                    await api.portalDecide({ token, linkId: r.id, decision: "approve" });
                    setDone(`وافقتي على ${r.portalName}، دابا يقدر يشوف ملفو.`); await load(); invalidate();
                  })}>وافق، هادا موكّلي</button>
                  <button type="button" className="min-h-12 flex-1 rounded-full bg-[var(--danger-bg)] px-5 font-bold text-[var(--danger)]"
                    onClick={() => run(async () => {
                      await api.portalDecide({ token, linkId: r.id, decision: "reject" });
                      setDone("ترفض الطلب."); await load(); invalidate();
                    })}>رفض</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {approved.length > 0 && (
        <div className="mt-5">
          <h3 className="text-lg font-bold text-[var(--text)]">موكّلين مفعلين</h3>
          <div className="mt-3 flex flex-col gap-3">
            {approved.map((r) => (
              <div key={r.id} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] p-4">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-lg font-extrabold text-[var(--text)]">{r.portalName}</p>
                  <p className="text-base text-[var(--dim)]" dir="ltr">{r.portalPhone}</p>
                </div>
                <button type="button" className="min-h-12 shrink-0 rounded-full bg-[var(--danger-bg)] px-5 font-bold text-[var(--danger)]"
                  onClick={() => run(async () => {
                    await api.portalDecide({ token, linkId: r.id, decision: "revoke" });
                    setDone(`تسد الدخول على ${r.portalName} في الحين.`); await load(); invalidate();
                  })}>سد الدخول</button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** صفحة الموكّل (/client): تسجيل/دخول + ملفو من بعد موافقة المحامي. */
function ClientPortalView() {
  const officeCode = new URLSearchParams(window.location.search).get("office") ?? "";
  const [tab, setTab] = useState<"register" | "login">(officeCode ? "register" : "login");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState(officeCode);
  const [portalToken, setPortalToken] = useState("");
  const [me, setMe] = useState<{ name: string; status: string; offices: PortalOffice[] } | null>(null);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const loadMe = async (t: string) => {
    const r = await api.portalMe({ portalToken: t });
    setMe(r);
  };
  useEffect(() => { loadMe("").catch(() => {}); /* eslint-disable-next-line */ }, []);
  const run = async (fn: () => Promise<void>) => {
    setErr(""); setDone("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "وقع مشكل"); }
  };
  const fmtDate = (ms: number) =>
    new Intl.DateTimeFormat("ar-MA-u-nu-latn", { day: "numeric", month: "long", year: "numeric" }).format(new Date(ms));
  if (me) {
    return (
      <div className="mx-auto min-h-screen w-full max-w-xl px-4 py-8" dir="rtl" lang="ar">
        <p className="text-center text-lg font-bold text-[var(--brass)]">بوابة الموكّل</p>
        <h1 className="mt-2 text-center text-3xl font-extrabold text-[var(--text)]">السلام {me.name}</h1>
        {me.status !== "approved" || !me.offices.length ? (
          <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
            <h2 className="text-2xl font-bold text-[var(--text)]">طلبك وصل للمحامي</h2>
            <p className="mt-2 text-lg leading-relaxed text-[var(--dim)]">
              ملي يوافق المحامي بنفسو، غادي يبان ليك هنا ملفك: الجلسة الجاية،
              فين وصلات القضية، والوثائق اللي خاصك تجيب. إلا طولات، عيط للمكتب.
            </p>
          </div>
        ) : me.offices.map((o, i) => (
          <div key={i} className="mt-6 flex flex-col gap-4">
            <div className="text-center">
              {o.officeLogo
                ? <img src={o.officeLogo} alt="" className="mx-auto max-h-24 max-w-56 object-contain" />
                : <p className="text-lg font-bold text-[var(--brass)]">{o.officeName}</p>}
              <p className="mt-1 text-base font-semibold text-[var(--dim)]">ملفك عند {o.officeName}</p>
            </div>
            {o.cases.length === 0 && (
              <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
                مازال ما تسجل حتى ملف بسميتك عند هاد المكتب.
              </p>
            )}
            {o.cases.map((c, j) => (
              <div key={j} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
                <h2 className="text-2xl font-bold text-[var(--text)]">{c.subject}</h2>
                <dl className="mt-4 grid grid-cols-2 gap-3 text-base">
                  {c.court && <div><dt className="font-semibold text-[var(--dim)]">المحكمة</dt><dd className="text-lg font-semibold text-[var(--text)]">{c.court}</dd></div>}
                  {c.caseNumber && <div><dt className="font-semibold text-[var(--dim)]">رقم الملف</dt><dd className="text-lg font-semibold text-[var(--text)]" dir="ltr">{c.caseNumber}</dd></div>}
                  <div><dt className="font-semibold text-[var(--dim)]">الحالة</dt><dd className="text-lg font-semibold text-[var(--text)]">{STATUS_LABEL[c.status as CaseRow["status"]] ?? c.status} · {c.stage}</dd></div>
                  {c.nextSessionDate && (
                    <div>
                      <dt className="font-semibold text-[var(--dim)]">الجلسة الجاية</dt>
                      <dd className="text-lg font-bold text-[var(--brass)]">
                        {fmtDay.format(parseKey(c.nextSessionDate))}
                        {c.nextSessionTime ? ` · ${c.nextSessionTime}` : ""}
                        {c.nextSessionCourtroom ? ` · ${c.nextSessionCourtroom}` : ""}
                      </dd>
                    </div>
                  )}
                </dl>
                {c.latestUpdate && (
                  <p className="mt-4 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-lg font-bold text-[var(--text)]">
                    آخر جديد: {c.latestUpdate.action}
                    <span className="block text-base font-semibold text-[var(--dim)]">{fmtDate(c.latestUpdate.createdAt)}</span>
                  </p>
                )}
                {c.requestedDocuments.length > 0 && (
                  <div className="mt-4">
                    <h3 className="text-lg font-bold text-[var(--danger)]">وثائق خاصك تجيب</h3>
                    <ul className="mt-1 flex flex-col gap-1">
                      {c.requestedDocuments.map((d) => (
                        <li key={d} className="text-lg text-[var(--text)]">• {d}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
        <button type="button" className={`${ghostBtn} mt-6 w-full`} onClick={() => run(async () => {
          await api.portalLogout({ portalToken });
          setMe(null); setPortalToken("");
        })}>خروج</button>
        <p className="mt-4 text-center text-base text-[var(--dim)]">
          هاد المعلومات من المكتب ديالك، والتأكيد الرسمي كيبقى عند المحكمة.
        </p>
      </div>
    );
  }
  return (
    <AuthShell title="بوابة الموكّل" sub="تبع ملفك عند المحامي: الجلسة الجاية، فين وصلات القضية، والوثائق اللي خاصك تجيب.">
      {demoActive() && (
        <p className="mt-4 rounded-2xl border-2 border-[var(--brass)] bg-[var(--brass-bg)] px-4 py-3 text-base font-bold leading-relaxed text-[var(--text)]">
          وضع الديمو: جرب برقم المثال <span dir="ltr">{DEMO_PORTAL_PHONE}</span> وكلمة السر{" "}
          <span dir="ltr">{DEMO_PORTAL_PASSWORD}</span> باش تشوف ملف موكّل مثال، ولا سجل برقم
          موكّل مثال آخر وغادي يبان طلبك عند المحامي في الديمو للموافقة.
        </p>
      )}
      <div className="mt-6 grid grid-cols-2 gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1" role="group" aria-label="حساب موكّل جديد ولا دخول">
        <button type="button" aria-pressed={tab === "register"} onClick={() => { setTab("register"); setErr(""); }}
          className={`min-h-13 rounded-xl px-3 py-3 text-lg font-bold ${tab === "register" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}>
          حساب موكّل جديد
        </button>
        <button type="button" aria-pressed={tab === "login"} onClick={() => { setTab("login"); setErr(""); }}
          className={`min-h-13 rounded-xl px-3 py-3 text-lg font-bold ${tab === "login" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}>
          عندي حساب
        </button>
      </div>
      <FormError msg={err} />
      {done && <p role="status" className="mt-4 rounded-2xl bg-[var(--ok-bg)] px-4 py-3 text-base font-semibold text-[var(--ok)]">{done}</p>}
      <form className="mt-5 flex w-full flex-col gap-4" onSubmit={(e: FormEvent) => {
        e.preventDefault();
        run(async () => {
          if (tab === "register") {
            const r = await api.portalRegister({ name: name.trim(), phone, password, officeCode: code.trim() });
            setPortalToken(r.token);
            setDone(r.message);
            await loadMe(r.token);
          } else {
            const r = await api.portalLogin({ phone, password });
            setPortalToken(r.token);
            await loadMe(r.token);
          }
        });
      }}>
        {tab === "register" && (
          <>
            <Field label="الاسم الكامل كيف ما هو في لاكارط ناسيونال *">
              <input aria-label="الاسم الكامل كيف ما هو في لاكارط ناسيونال" autoComplete="name" className={authInputCls}
                value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: محمد العلوي" />
            </Field>
            <Field label="كود المكتب (من QR ديال المحامي) *">
              <input aria-label="كود المكتب" dir="ltr" className={`${authInputCls} text-left`}
                value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="MOUKIL-XXXXXX-XXXXXX" />
            </Field>
          </>
        )}
        <Field label="رقم التيليفون *">
          <input aria-label="رقم التيليفون" autoComplete="tel" dir="ltr" inputMode="tel" className={`${authInputCls} text-left`}
            value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0612345678" />
        </Field>
        <Field label="كلمة السر *">
          <input type="password" aria-label="كلمة سر الموكّل" autoComplete={tab === "register" ? "new-password" : "current-password"}
            dir="ltr" className={`${authInputCls} text-left`} value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
        </Field>
        {tab === "register" && (
          <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-base text-[var(--dim)]">
            كلمة السر: 8 على الأقل، فيهم حرف ورقم. ملي تسجل، المحامي خاصو يوافق
            بنفسو عاد يبان ليك ملفك — حتى واحد ما يشوف ملفك بلا موافقتو.
          </p>
        )}
        <button type="submit" className={primaryBtn}>
          {tab === "register" ? "صايب حساب الموكّل" : "دخول"}
        </button>
      </form>
      <a href="/" className="mt-5 flex min-h-12 items-center justify-center text-base font-bold text-[var(--brass)] underline">
        أنا محامي ولا كاتب، ماشي موكّل
      </a>
    </AuthShell>
  );
}

/** الأمان: كود ثانٍ TOTP + سجل التدقيق + نسخ/تصدير (الإعدادات) */
function SecurityCard({ data, token }: { data: Data; token: string }) {
  const invalidate = useInvalidate();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [secret, setSecret] = useState("");
  const [feesPin, setFeesPin] = useState("");
  const [confirmWord, setConfirmWord] = useState("");
  const [pendingImport, setPendingImport] = useState<unknown>(null);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const run = async (fn: () => Promise<void>) => {
    setErr(""); setDone("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "وقع مشكل"); }
  };
  return (
    <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="text-xl font-bold text-[var(--text)]">الأمان والسر المهني</h2>
      <p className="mt-2 text-base leading-relaxed text-[var(--dim)]">
        ملفاتك محمية: اتصال مشفر، قاعدة بيانات مشفرة، كلمات سر مهشية ما كتتخزنش
        كيف ما هي، وكل مستخدم كيشوف غير اللي مسموح ليه. كل حركة مسجلة في سجل
        التدقيق، والكود الثاني كيزيد طبقة حماية على الدخول.
      </p>
      <FormError msg={err} />
      {done && <p role="status" className="mt-2 rounded-xl bg-[var(--ok-bg)] px-4 py-3 font-semibold text-[var(--ok)]">{done}</p>}

      <h3 className="mt-4 text-lg font-bold text-[var(--text)]">
        الكود الثاني في التيليفون {data.account?.totpEnabled ? "— خدام" : "— ما مفعلش"}
      </h3>
      <p className="mt-1 text-base text-[var(--dim)]">
        كود من 6 أرقام من تطبيق مصادقة (Google Authenticator ولا بحالو) زيادة على كلمة السر.
      </p>
      <div className="mt-3 flex flex-col gap-3">
        <Field label="كلمة السر الحالية">
          <input type="password" aria-label="كلمة السر للأمان" dir="ltr" className={`${authInputCls} text-left`}
            value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
        </Field>
        {!data.account?.totpEnabled && !secret && (
          <button type="button" className={primaryBtn} onClick={() => run(async () => {
            const r = await api.totpSetup({ token, password });
            setSecret(r.secret);
            setDone("دخل هاد المفتاح في تطبيق المصادقة، من بعد أكد بالكود اللي يطلع ليك.");
          })}>بدا تفعيل الكود الثاني</button>
        )}
        {secret && (
          <>
            <p className="break-all rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-center text-lg font-bold tracking-widest text-[var(--text)]" dir="ltr">{secret}</p>
            <Field label="الكود من تطبيق المصادقة">
              <input aria-label="كود المصادقة" dir="ltr" inputMode="numeric" maxLength={6}
                className={`${authInputCls} text-center tracking-[0.5em]`} value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="000000" />
            </Field>
            <button type="button" className={primaryBtn} onClick={() => run(async () => {
              await api.totpConfirm({ token, code });
              setSecret(""); setCode(""); setPassword("");
              setDone("تفعل الكود الثاني من دابا الدخول خاصو كلمة السر + كود التيليفون.");
              invalidate();
            })}>أكد وفعل</button>
          </>
        )}
        {data.account?.totpEnabled && (
          <>
            <Field label="كود التيليفون (باش تحيدو)">
              <input aria-label="كود التيليفون للإلغاء" dir="ltr" inputMode="numeric" maxLength={6}
                className={`${authInputCls} text-center tracking-[0.5em]`} value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="000000" />
            </Field>
            <button type="button" className="min-h-12 rounded-full bg-[var(--danger-bg)] px-5 font-bold text-[var(--danger)]"
              onClick={() => run(async () => {
                await api.totpDisable({ token, password, code });
                setCode(""); setPassword(""); setDone("تحيد الكود الثاني."); invalidate();
              })}>حيد الكود الثاني</button>
          </>
        )}
      </div>

      {data.office?.isOwner && (
        <>
          <h3 className="mt-6 text-lg font-bold text-[var(--text)]">النسخة الاحتياطية والتصدير</h3>
          <p className="mt-1 text-base text-[var(--dim)]">
            نسخة يومية كاملة أوتوماتيك (آخر 30 يوم، بالوثائق المصورة) عند نفس
            المزود، + «صدّر نسخة» ملف واحد تخزنو برا عندك. الأتعاب في التصدير
            خاصها رمزها. الاسترجاع كيطلب تكتب «استرجاع» بالضبط.
          </p>
          <div className="mt-3 flex flex-col gap-3">
            <Field label="رمز الأتعاب (إلا بغيتيها في التصدير)">
              <input type="password" aria-label="رمز الأتعاب للتصدير" dir="ltr" inputMode="numeric" maxLength={8}
                className={`${authInputCls} text-center tracking-[0.5em]`} value={feesPin}
                onChange={(e) => setFeesPin(e.target.value.replace(/\D/g, ""))} placeholder="••••" />
            </Field>
            <button type="button" className={primaryBtn} onClick={() => run(async () => {
              const r = await api.exportData({ token, pin: feesPin });
              downloadBlobFile(`dalil-export-${toKey(new Date())}.json`,
                new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }));
              setDone("تنزلات النسخة. خزنها في بلاصة آمنة برا التطبيق.");
            })}>صدّر نسخة</button>
            <button type="button" className={ghostBtn} onClick={() => run(async () => {
              const r = await api.backupNow({ token });
              setDone(`تصايبات نسخة اليوم ${r.date} (آخر 30 يوم كيبقاو).`);
              invalidate();
            })}>صايب نسخة دابا</button>
            <Field label="كلمة التأكيد للاسترجاع: كتب «استرجاع» بالضبط">
              <input aria-label="كلمة تأكيد الاسترجاع" className={authInputCls}
                value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)}
                placeholder="استرجاع" />
            </Field>
            <label className="flex min-h-12 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] px-5 font-bold text-[var(--text)]">
              اختار ملف النسخة للاسترجاع
              <input type="file" accept="application/json" className="hidden" aria-label="ملف الاسترجاع"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  run(async () => {
                    const parsed = JSON.parse(await f.text());
                    setPendingImport(parsed.data ?? parsed);
                    setDone("الملف واجد. كتب «استرجاع» واضغط «استرجع نسخة».");
                  });
                }} />
            </label>
            {pendingImport !== null && (
              <button type="button" className={primaryBtn} disabled={confirmWord !== "استرجاع"}
                onClick={() => run(async () => {
                  await api.importData({ token, data: pendingImport, confirmWord });
                  setPendingImport(null); setConfirmWord("");
                  setDone("تسترجعات البيانات من الملف."); invalidate();
                })}>استرجع نسخة</button>
            )}
            {(data.backups || []).length > 0 && (
              <div className="flex flex-col gap-2">
                <p className="font-bold text-[var(--text)]">النسخ اليومية (آخر 30):</p>
                {data.backups.map((b) => (
                  <div key={b.date} className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-alt)] px-4 py-2">
                    <span className="font-semibold text-[var(--text)]" dir="ltr">{b.date}</span>
                    <button type="button" disabled={confirmWord !== "استرجاع"}
                      className="min-h-11 rounded-xl bg-[var(--surface)] px-4 font-bold text-[var(--text)] disabled:opacity-50"
                      onClick={() => run(async () => {
                        await api.restoreDailyBackup({ token, date: b.date, confirmWord });
                        setConfirmWord("");
                        setDone(`تسترجعات نسخة ${b.date}`); invalidate();
                      })}>استرجع نسخة</button>
                  </div>
                ))}
                {confirmWord !== "استرجاع" && (
                  <p className="text-base text-[var(--dim)]">
                    باش تسترجع أي نسخة، كتب «استرجاع» في الخانة الفوق أولا.
                  </p>
                )}
              </div>
            )}
          </div>

          <h3 className="mt-6 text-lg font-bold text-[var(--text)]">سجل التدقيق الثابت — شكون شاف/بدل/مسح</h3>
          <p className="mt-1 text-base text-[var(--dim)]">
            السجل ما كيتبدلش وما كيتمسحش من التطبيق: كل زيادة/تبديل/مسح
            مسجلة بشكون ووقتها وشنو كان قبل وشنو ولا بعد.
          </p>
          {(data.audit || []).length === 0 ? (
            <p className="mt-1 text-base text-[var(--dim)]">السجل خاوي دابا، غادي يتعمر مع الخدمة.</p>
          ) : (
            <div className="mt-2 flex max-h-96 flex-col gap-2 overflow-y-auto">
              {data.audit.map((a, i) => (
                <div key={`${a.id}-${a.at}-${i}`} className="rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-base text-[var(--text)]">
                  <p>
                    <b>{a.actorName || "—"}</b> {a.action} {a.entity}
                    {a.entityId ? ` #${a.entityId}` : ""}
                    {a.detail ? ` — ${a.detail}` : ""}
                    <span className="block text-sm text-[var(--dim)]">
                      {new Date(a.at).toLocaleString("fr-MA")}
                      {a.role ? ` · ${TEAM_ROLE_LABEL[a.role as TeamRole] ?? a.role}` : ""}
                    </span>
                  </p>
                  {(a.before !== null && a.before !== undefined ||
                    a.after !== null && a.after !== undefined) && (
                    <details className="mt-1">
                      <summary className="min-h-11 cursor-pointer py-2 font-bold text-[var(--brass)]">
                        قبل ← بعد
                      </summary>
                      <pre dir="ltr" className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--surface)] p-2 text-left text-xs text-[var(--text)]">
                        {JSON.stringify({ before: a.before ?? null, after: a.after ?? null }, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** صفحة «الإعدادات»: كتجمع كل ما ماشي خدمة يومية (وضع الاستعمال،
 *  كلمة السر، الفريق، الحسابات للمدير، الدليل، الشروط، الخروج)
 *  باش الصفحة الرئيسية والهيدر يبقى عندهم شانهم وغير الخدمة
 *  المهمة تبان فيهم. الصلاحيات ما تبدلاتش: الحسابات للمدير وحده. */
function SettingsPage({
  data,
  token,
  mode,
  switchMode,
  onClose,
  onOpenAdmin,
  onOpenTeam,
  onOpenGuide,
  onOpenTerms,
  onLogout,
  logoutPending,
  onGoTab,
}: {
  data: Data;
  token: string;
  mode: Mode;
  switchMode: (m: Mode) => void;
  onClose: () => void;
  onOpenAdmin: () => void;
  onOpenTeam: () => void;
  onOpenGuide: () => void;
  onOpenTerms: () => void;
  onLogout: () => void;
  logoutPending: boolean;
  onGoTab: (t: Tab) => void;
}) {
  const arrange = mode === "arrange";
  const rowCls =
    "flex min-h-16 w-full items-center gap-3.5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] ps-5 pe-4 py-3.5 text-start";
  const rows: {
    key: string;
    icon: string;
    title: string;
    desc: string;
    badge?: number;
    badgeLabel?: string;
    onClick: () => void;
  }[] = [
    { key: "tab-planning", icon: I.calendar, title: "التخطيط والجلسات", desc: "جلسات ومواعيد المكتب كاملة", onClick: () => onGoTab("planning") },
    { key: "tab-deadlines", icon: I.clock, title: "الآجال", desc: "الآجال القانونية والتنبيهات", onClick: () => onGoTab("deadlines") },
    { key: "tab-clients", icon: I.users, title: "الموكّلين", desc: "لائحة الموكّلين وملفاتهم", onClick: () => onGoTab("clients") },
    { key: "tab-docs", icon: I.file, title: "الوثائق والنماذج", desc: "النماذج الإدارية والوثائق", onClick: () => onGoTab("docs") },
    { key: "tab-archive", icon: I.archive, title: "الأرشيف", desc: "وثائق الموكّلين القديمة", onClick: () => onGoTab("archive") },
    { key: "tab-tasks", icon: I.checkSquare, title: "المهام", desc: "مهام المكتب والفريق", onClick: () => onGoTab("tasks") },
    {
      key: "team",
      icon: I.users,
      title: "المكتب والفريق",
      desc:
        data.office && !data.office.isOwner
          ? `انت ${TEAM_ROLE_LABEL[data.office.myRole]} في مكتب ${data.office.ownerName} · ${data.office.members.length} في الفريق`
          : (data.office?.members.length ?? 1) > 1
            ? `${data.office!.members.length} في الفريق · أسند المهام لكل واحد وتابع شنو سالا`
            : "زيد الكاتب ولا الفريق ديالك، وأسند المهام لكل واحد بلا ما تعيط ليه",
      badge: (data.office?.members.length ?? 1) > 1 ? data.office!.members.length : undefined,
      badgeLabel: "أعضاء الفريق",
      onClick: onOpenTeam,
    },
    ...(data.isAdmin
      ? [
          {
            key: "accounts",
            icon: I.users,
            title: "الحسابات",
            desc: "الموافقة على طلبات الحساب، التوقيف، كلمات السر وتتبع الاشتراك",
            badge: data.pendingCount > 0 ? data.pendingCount : undefined,
            badgeLabel: "طلبات كيتسناو الموافقة",
            onClick: onOpenAdmin,
          },
        ]
      : []),
    {
      key: "guide",
      icon: I.book,
      title: "دليل الاستعمال",
      desc: "شرح كيفية استعمال التطبيق خطوة بخطوة، من طلب الحساب إلى رابط الموكّل",
      onClick: onOpenGuide,
    },
    {
      key: "terms",
      icon: I.file,
      title: "شروط الاستعمال وحماية البيانات",
      desc: "طبيعة الخدمة واستقلاليتها، وكيفاش كتحمى بيانات الموكّلين",
      onClick: onOpenTerms,
    },
  ];
  return (
    <div
      dir="rtl"
      lang="ar"
      className="fixed inset-0 z-50 overflow-y-auto bg-[var(--bg)]"
      role="dialog"
      aria-modal="true"
      aria-label="الإعدادات"
    >
      <div className="mx-auto max-w-2xl px-4 pb-safe pt-safe">
        <div className="flex items-center justify-between gap-3 py-3">
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-12 items-center gap-2 text-lg font-bold text-[var(--brass)]"
          >
            <Icon d={I.back} size={22} /> رجوع
          </button>
        </div>
        <div className="dalil-title-row relative mx-auto w-full max-w-2xl">
          <ScalesImg className="dalil-scales-header dalil-scales-side-start" />
          <p className="text-xl font-extrabold text-[var(--text)]">دليل المحامي والكتّاب</p>
          <ScalesImg flip className="dalil-scales-header dalil-scales-side-end" />
        </div>
        <h1 className="mt-3 text-center text-3xl font-bold text-[var(--text)]">حسابي والمزيد</h1>
        {data.account && (
          <p className="mt-2 text-center text-lg text-[var(--dim)]">
            {data.account.name} · {professionLabel(data.account.profession)}
            {data.account.role === "admin" ? " · مدير" : ""}
            {data.office && !data.office.isOwner
              ? ` · ${TEAM_ROLE_LABEL[data.office.myRole]} في مكتب ${data.office.ownerName}`
              : ""}
          </p>
        )}

        {data.isAdmin && data.pendingCount > 0 && (
          <button
            type="button"
            onClick={onOpenAdmin}
            className="mt-5 block w-full rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-center text-base font-bold text-[var(--text)]"
          >
            كاينين {data.pendingCount} طلبات حساب كيتسناو الموافقة ديالك — برك هنا
          </button>
        )}
        {data.isAdmin && data.legacyUnclaimed && (
          <button
            type="button"
            onClick={onOpenAdmin}
            className="mt-3 block w-full rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-center text-base font-bold text-[var(--text)]"
          >
            الخدمة القديمة باقي ما تعينات لحتى حساب — برك هنا باش تعينها لصاحبها
          </button>
        )}

        <section className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="text-xl font-bold text-[var(--text)]">وضع الاستعمال</h2>
          <div
            className="mt-3 grid grid-cols-2 gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface-alt)] p-1"
            role="group"
            aria-label="وضع الاستعمال"
          >
            <button
              type="button"
              aria-pressed={mode === "arrange"}
              onClick={() => switchMode("arrange")}
              className={`min-h-12 rounded-xl px-3 py-2 text-base font-bold ${
                mode === "arrange"
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "text-[var(--dim)]"
              }`}
            >
              تعديل
            </button>
            <button
              type="button"
              aria-pressed={mode === "simple"}
              onClick={() => switchMode("simple")}
              className={`min-h-12 rounded-xl px-3 py-2 text-base font-bold ${
                mode === "simple"
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "text-[var(--dim)]"
              }`}
            >
              مشاهدة
            </button>
          </div>
          <p className="mt-2 text-base leading-relaxed text-[var(--dim)]">
            {arrange
              ? "وضع تعديل هو الافتراضي: دبر خدمتك براسك، زيد وعدل الموكّلين والملفات والمواعيد ديالك."
              : "وضع مشاهدة اختيار: شوف شنو عندك اليوم، وملي تسالي شي مهمة برك على «ساليت»."}
          </p>
        </section>

        <RemindersCard data={data} />
        {data.office?.isOwner && data.account?.profession === "lawyer" && <FeesCard data={data} token={token} />}
        {data.office?.isOwner && data.account?.profession === "lawyer" && <OfficeIdentityCard data={data} token={token} />}
        {data.office?.isOwner && data.account?.profession === "lawyer" && <ClientPortalCard data={data} token={token} />}
        <SecurityCard data={data} token={token} />

        <div className="mt-5 flex flex-col gap-3">
          {rows.map((r) => (
            <button key={r.key} type="button" onClick={r.onClick} className={rowCls}>
              <span className="shrink-0 text-[var(--brass)]">
                <Icon d={r.icon} size={30} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2 text-lg font-bold text-[var(--text)]">
                  {r.title}
                  {r.badge !== undefined && (
                    <span
                      aria-label={`${r.badge} ${r.badgeLabel ?? ""}`}
                      className="absolute -end-1 -top-1 flex h-6 min-w-6 items-center justify-center rounded-full bg-[var(--danger)] px-1 text-sm font-bold text-white"
                    >
                      {r.badge}
                    </span>
                  )}
                </span>
                <span className="block text-base text-[var(--dim)]">{r.desc}</span>
              </span>
              <span className="shrink-0 text-[var(--dim)]">
                <Icon d={I.chevL} size={22} />
              </span>
            </button>
          ))}
        </div>

        <div className="mt-5">
          <ChangePasswordCard token={token} />
        </div>

        <button
          type="button"
          onClick={onLogout}
          disabled={logoutPending}
          className="flex min-h-14 w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--danger)] bg-[var(--danger-bg)] px-5 text-lg font-extrabold text-[var(--danger)] disabled:opacity-50"
        >
          <Icon d={I.lock} size={22} /> خروج
        </button>
        <p className="mx-auto mt-4 max-w-md text-center text-sm leading-relaxed text-[var(--dim)]">
          هاد التطبيق أداة مساعدة مستقلة لتنظيم المكتب، ما كيمثلش وزارة العدل ولا
          المحاكم. الروابط الخارجية كتحل المصدر الرسمي مباشرة.
        </p>
        <div className="pb-12" />
      </div>
    </div>
  );
}


/* ---------- صفحة الموكّل العمومية (/c/<token>) ---------- */
interface PublicCase {
  clientName: string;
  subject: string;
  caseNumber: string;
  court: string;
  caseType: string;
  status: CaseRow["status"];
  officeName: string;
  officeLogo?: string;
  latestUpdate: { action: string; nextSessionDate: string; note: string; createdAt: number } | null;
  updates: { action: string; nextSessionDate: string; note: string; createdAt: number }[];
  nextSessionDate: string;
  nextSessionTime: string;
  missingDocuments: string[];
}
function PublicCaseView({ token }: { token: string }) {
  const [data, setData] = useState<PublicCase | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (demoActive()) {
      const local = demoPublicCase(token);
      if (local) setData(local as PublicCase);
      else setErr("هاد رابط المثال ما بقاش خدام، صايب رابط جديد من داخل الديمو");
      return;
    }
    fetch(`/api/public/case?token=${encodeURIComponent(token)}`)
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error(j?.error || "هاد الرابط ما خدامش");
        setData(j as PublicCase);
      })
      .catch((e) => setErr(e.message));
  }, [token]);
  const fmtDate = (ms: number) =>
    new Intl.DateTimeFormat("ar-MA-u-nu-latn", { day: "numeric", month: "long", year: "numeric" }).format(new Date(ms));
  return (
    <div className="mx-auto min-h-screen w-full max-w-xl px-4 py-8" dir="rtl">
      {demoActive() && (
        <p className="mb-4 rounded-2xl border-2 border-[var(--brass)] bg-[var(--brass-bg)] px-4 py-3 text-center text-base font-bold text-[var(--text)]">
          وضع الديمو — هادا ملف مثال وهمي، هكا كيشوف الموكّل جديد ملفو
        </p>
      )}
      {data?.officeLogo
        ? <img src={data.officeLogo} alt="" className="mx-auto max-h-24 max-w-56 object-contain" />
        : <p className="text-center text-lg font-bold text-[var(--brass)]">دليل المحامي والكتّاب</p>}
      {err && (
        <div className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
          <h1 className="text-2xl font-bold text-[var(--text)]">{err}</h1>
          <p className="mt-2 text-lg text-[var(--dim)]">تواصل مع المكتب باش يصيفط ليك رابط جديد.</p>
        </div>
      )}
      {!err && !data && <p className="mt-10 text-center text-lg text-[var(--dim)]">كنجيبو جديد الملف…</p>}
      {data && (
        <div className="mt-6 flex flex-col gap-4">
          <div className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <p className="text-base font-semibold text-[var(--dim)]">السلام {data.clientName}، هادا جديد ملفك عند {data.officeName}</p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--text)]">{data.subject}</h1>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-base">
              {data.court && (
                <div><dt className="font-semibold text-[var(--dim)]">المحكمة</dt><dd className="text-lg font-semibold text-[var(--text)]">{data.court}</dd></div>
              )}
              {data.caseNumber && (
                <div><dt className="font-semibold text-[var(--dim)]">رقم الملف</dt><dd className="text-lg font-semibold text-[var(--text)]" dir="ltr">{data.caseNumber}</dd></div>
              )}
              <div><dt className="font-semibold text-[var(--dim)]">الحالة</dt><dd className="text-lg font-semibold text-[var(--text)]">{STATUS_LABEL[data.status]}</dd></div>
              {data.nextSessionDate && (
                <div>
                  <dt className="font-semibold text-[var(--dim)]">الجلسة الجاية</dt>
                  <dd className="text-lg font-bold text-[var(--brass)]">
                    {fmtDay.format(parseKey(data.nextSessionDate))}
                    {data.nextSessionTime ? ` · ${data.nextSessionTime}` : ""}
                  </dd>
                </div>
              )}
            </dl>
          </div>
          {data.latestUpdate ? (
            <div className="rounded-3xl border border-[var(--brass)] bg-[var(--brass-bg)] p-5">
              <p className="text-base font-bold text-[var(--brass)]">آخر جديد · {fmtDate(data.latestUpdate.createdAt)}</p>
              <p className="mt-1 text-xl font-bold text-[var(--text)]">{data.latestUpdate.action}</p>
              {data.latestUpdate.note && <p className="mt-1 text-lg text-[var(--text)]">{data.latestUpdate.note}</p>}
            </div>
          ) : (
            <p className="rounded-2xl bg-[var(--surface-alt)] px-4 py-5 text-center text-lg text-[var(--dim)]">
              مازال ما تسجل حتى جديد، ملي يكون شي جديد غادي يبان هنا.
            </p>
          )}
          {data.missingDocuments.length > 0 && (
            <div className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
              <h2 className="text-xl font-bold text-[var(--danger)]">وثائق ناقصة خاصها تجي</h2>
              <ul className="mt-2 flex flex-col gap-1">
                {data.missingDocuments.map((d) => (
                  <li key={d} className="text-lg text-[var(--text)]">• {d}</li>
                ))}
              </ul>
            </div>
          )}
          {data.updates.length > 1 && (
            <div className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
              <h2 className="text-xl font-bold text-[var(--text)]">الجديد اللي فات</h2>
              <div className="mt-3 flex flex-col gap-3">
                {data.updates.slice(1).map((u, i) => (
                  <div key={i} className="border-b border-[var(--border)] pb-3 last:border-0 last:pb-0">
                    <p className="text-lg font-semibold text-[var(--text)]">{u.action}</p>
                    <p className="text-base text-[var(--dim)]">{fmtDate(u.createdAt)}{u.note ? ` — ${u.note}` : ""}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
          <p className="text-center text-base text-[var(--dim)]">
            هاد المعلومات من المكتب ديالك، والتأكيد الرسمي كيبقى عند المحكمة.
          </p>
        </div>
      )}
    </div>
  );
}

/** إشعار المدير بطلبات الحساب المعلقة: بانر واضح في الشاشة الرئيسية
    (ماشي غير بادج داخل الإعدادات)، بأسماء الطالبين وزر قبول/رفض نيشان.
    إلا كان المتصفح عاطي إذن التنبيهات، كيطلع تنبيه مرة وحدة لكل طلب جديد. */
function PendingRequestsBanner({
  data,
  token,
  onOpenAdmin,
}: {
  data: Data;
  token: string;
  onOpenAdmin: () => void;
}) {
  const invalidate = useInvalidate();
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const pending = data.accounts.filter((a) => a.status === "pending");
  const pendingIds = pending.map((a) => a.id).join(",");
  useEffect(() => {
    if (!pendingIds || demoActive()) return;
    try {
      const seen = localStorage.getItem("ktb-pending-notified") ?? "";
      const fresh = pending.filter((a) => !seen.split(",").includes(String(a.id)));
      if (fresh.length && "Notification" in window && Notification.permission === "granted") {
        new Notification("طلب حساب جديد كيتسنى القبول", {
          body: fresh.map((a) => a.name).join("، "),
        });
      }
      localStorage.setItem("ktb-pending-notified", pendingIds);
    } catch {
      /* التنبيه غير زيادة، البانر هو الأساس */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingIds]);
  const act = useMutation({
    mutationFn: (v: { accountId: number; status: "active" | "disabled" }) =>
      api.adminSetAccountStatus({ token, accountId: v.accountId, status: v.status }),
    onSuccess: invalidate,
    onError: (e) => setErr(e.message),
  });
  if (!data.isAdmin || pending.length === 0) return null;
  return (
    <section
      role="alert"
      aria-label="طلبات حساب كيتسناو القبول"
      className="mb-4 rounded-3xl border-2 border-[var(--danger)] bg-[var(--danger-bg)] p-4"
    >
      <h2 className="flex items-center gap-2 text-xl font-extrabold text-[var(--danger)]">
        <Icon d={I.bell} size={26} />
        كاين {pending.length} طلب حساب كيتسنى القبول ديالك
        <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-[var(--danger)] px-1.5 text-base font-bold text-white">
          {pending.length}
        </span>
      </h2>
      <FormError msg={err} />
      {done && (
        <p role="status" className="mt-2 rounded-2xl bg-[var(--ok-bg)] px-4 py-2 text-base font-semibold text-[var(--ok)]">
          {done}
        </p>
      )}
      <ul className="mt-3 flex flex-col gap-3">
        {pending.map((a) => (
          <li key={a.id} className="rounded-2xl bg-[var(--surface)] p-3">
            <p className="text-lg font-bold text-[var(--text)]">
              {a.name} · {professionLabel(a.profession)}
            </p>
            <p className="text-base text-[var(--dim)]" dir="ltr">
              {a.username}
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={act.isPending}
                className="flex min-h-12 flex-1 items-center justify-center gap-1 rounded-xl bg-[var(--ok-bg)] px-4 text-base font-bold text-[var(--ok)]"
                onClick={() => {
                  setErr(""); setDone("");
                  act.mutate(
                    { accountId: a.id, status: "active" },
                    { onSuccess: () => setDone(`توافق على ${a.name}، يقدر يدخل دابا بحسابو.`) },
                  );
                }}
              >
                <Icon d={I.check} size={20} /> قبول
              </button>
              <button
                type="button"
                disabled={act.isPending}
                className="flex min-h-12 flex-1 items-center justify-center gap-1 rounded-xl bg-[var(--danger-bg)] px-4 text-base font-bold text-[var(--danger)]"
                onClick={() => {
                  setErr(""); setDone("");
                  act.mutate(
                    { accountId: a.id, status: "disabled" },
                    { onSuccess: () => setDone(`ترفض طلب ${a.name}.`) },
                  );
                }}
              >
                <Icon d={I.x} size={20} /> رفض
              </button>
            </div>
          </li>
        ))}
      </ul>
      <button type="button" className={`${ghostBtn} mt-3 w-full`} onClick={onOpenAdmin}>
        شوف إدارة الحسابات كاملة
      </button>
    </section>
  );
}

/* ---------- App ---------- */
const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: "today", label: "الرئيسية", icon: I.home },
  { key: "planning", label: "التخطيط", icon: I.calendar },
  { key: "deadlines", label: "الآجال", icon: I.clock },
  { key: "cases", label: "الملفات", icon: I.folder },
  { key: "clients", label: "الموكّلين", icon: I.users },
  { key: "archive", label: "الأرشيف", icon: I.archive },
  { key: "docs", label: "الوثائق", icon: I.file },
  { key: "tasks", label: "المهام", icon: I.checkSquare },
];

export function App() {
  const publicToken = /^\/c\/([A-Za-z0-9_-]{32,})$/.exec(window.location.pathname)?.[1];
  if (publicToken) return <PublicCaseView token={publicToken} />;
  if (window.location.pathname === "/client") return <ClientPortalView />;
  const today = toKey(new Date());
  const [mode, setMode] = useState<Mode>(() => {
    try {
      const stored = localStorage.getItem("clerk-mode-v2");
      return stored === "simple" ? "simple" : "arrange";
    } catch {
      return "arrange";
    }
  });
  const [demo, setDemo] = useState<boolean>(() => demoActive());
  const [showAdmin, setShowAdmin] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showTeam, setShowTeam] = useState(false);
  const [tab, setTab] = useState<Tab>(() => {
    // ملي يبرك على إشعار Push كيتحل على شاشة الآجال نيشان
    try {
      const t = new URLSearchParams(window.location.search).get("tab");
      return t === "deadlines" ? "deadlines" : "today";
    } catch { return "today"; }
  });
  const [openCaseId, setOpenCaseId] = useState<number | null>(null);
  const [openClientId, setOpenClientId] = useState<number | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [viewer, setViewer] = useState<{ fileId: number; groupIds: number[] } | null>(null);
  const [confirm, setConfirm] = useState<{ label: string; fn: (reason: string) => Promise<unknown>; requireReason?: boolean } | null>(null);
  const [confirmReason, setConfirmReason] = useState("");
  const [confirmErr, setConfirmErr] = useState("");
  // التوكن غير في الذاكرة؛ الجلسة الدائمة في كوكي HttpOnly عند السيرفر.
  const [token, setToken] = useState<string>(() => (demoActive() ? DEMO_TOKEN : ""));
  const saveToken = (t: string) => {
    setToken(t);
    try { localStorage.removeItem("clerk-account-token"); } catch { /* */ }
  };

  const query = useQuery({
    queryKey: ["all", token, demo],
    queryFn: () => api.getAll({ token }),
    // Keep the current screen while a new unlock token loads, so forms
    // (e.g. the password-change confirmation) are not unmounted mid-flow.
    // الديمو والحقيقي ما يتخلطوش: ملي كتدخل ولا تخرج من الديمو ما كنبينوش
    // بيانات الجهة الأخرى حتى ولو غير لحظة.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === demo ? prev : undefined),
    // تحديث دوري: طلب حساب جديد يبان للمدير في البانر بلا ما يعاود يفتح
    refetchInterval: 60_000,
  });

  // Stay signed in until the person himself presses «خروج»: when the
  // stored token was lost between opens, the server recognizes the
  // signed-in identity and hands back a fresh token to keep; a token
  // that no longer opens anything (logout elsewhere, disabled account)
  // is dropped instead of being retried forever.
  useEffect(() => {
    if (!query.data || query.isPlaceholderData) return;
    if (query.data.sessionToken && query.data.sessionToken !== token) {
      saveToken(query.data.sessionToken);
    } else if (query.data.locked && token && !query.data.subscriptionExpired) {
      saveToken("");
    }
    // saveToken is stable enough for this sync; token/query drive it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data, query.isPlaceholderData, token]);
  // تنبيهات الجلسات: كل ما تبدلات البيانات كنعاودو جدولة التنبيهات
  // في ابليكاسيو الهاتف (نهار قبل الجلسة وصباحها)
  const sessionsSig = query.data && !query.data.locked
    ? query.data.sessions.map((x) => `${x.id}:${x.date}:${x.time}:${x.done}`).join("|")
      + "#" + query.data.cases.map((x) => `${x.id}:${x.archived ? 1 : 0}`).join("|")
    : "";
  useEffect(() => {
    if (query.data && !query.isPlaceholderData) syncReminders(query.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionsSig, query.isPlaceholderData]);
  const invalidate = useInvalidate();
  const toggle = useMutation({
    mutationFn: (t: Task) => api.toggleTask({ id: t.id, done: !t.done, token }),
    onSuccess: invalidate,
    onError: () => {},
  });

  const logout = useMutation({
    mutationFn: () => (demoActive() ? Promise.resolve({ ok: true as const }) : api.logout({ token })),
    onSuccess: () => {
      if (demoActive()) { exitDemoMode(); return; }
      syncReminders(null);
      setShowAdmin(false);
      setShowSettings(false);
      setOpenCaseId(null);
      setOpenClientId(null);
      saveToken("");
    },
    onError: () => { if (demoActive()) { exitDemoMode(); return; } syncReminders(null); saveToken(""); },
  });

  const enterDemoMode = () => {
    enterDemo();
    setDemo(true);
    setShowAdmin(false);
    setShowSettings(false);
    setOpenCaseId(null);
    setOpenClientId(null);
    setSheet(null);
    setTab("today");
    setMode("arrange");
    saveToken(DEMO_TOKEN);
    invalidate();
  };
  const exitDemoMode = () => {
    exitDemo();
    setDemo(false);
    setShowAdmin(false);
    setShowSettings(false);
    setShowTeam(false);
    setOpenCaseId(null);
    setOpenClientId(null);
    setSheet(null);
    setViewer(null);
    setTab("today");
    saveToken("");
    invalidate();
  };
  const resetDemoMode = () => {
    resetDemo();
    setOpenCaseId(null);
    setOpenClientId(null);
    setSheet(null);
    setViewer(null);
    setTab("today");
    invalidate();
  };

  const switchMode = (m: Mode) => {
    setMode(m);
    if (demoActive()) return; // وضع الديمو ما يبدلش وضعك الحقيقي
    try {
      localStorage.setItem("clerk-mode-v2", m);
    } catch {
      /* storage unavailable */
    }
  };

  const data = query.data;
  const arrange = mode === "arrange";

  const vp: VP | null = data
    ? {
        data,
        today,
        arrange,
        switchToArrange: () => switchMode("arrange"),
        token,
        openCase: (id) => {
          setOpenClientId(null);
          setOpenCaseId(id);
        },
        openClient: (id) => {
          setOpenCaseId(null);
          setOpenClientId(id);
        },
        openFile: (file, group) =>
          setViewer({ fileId: file.id, groupIds: group.map((f) => f.id) }),
        setSheet,
        toggleTask: (t) => {
          // مهمة الفريق ملي تسالى: يكتب العضو شنو دار باش يشوفها مول المكتب.
          if (!t.done && (data.office?.members.length ?? 1) > 1) {
            setSheet({ kind: "completeTask", task: t });
          } else {
            toggle.mutate(t);
          }
        },
        confirmDelete: (label, fn, requireReason) => {
          setConfirmErr("");
          setConfirmReason("");
          setConfirm({ label, fn, requireReason });
        },
        goTab: (t) => {
          setOpenCaseId(null);
          setOpenClientId(null);
          setTab(t);
        },
      }
    : null;

  const openCase = data && openCaseId ? data.cases.find((c) => c.id === openCaseId) : undefined;
  useEffect(() => {
    if (openCaseId && token) {
      api.auditView({ token, entity: "ملف", entityId: openCaseId, detail: "" }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openCaseId]);
  const openClient =
    data && openClientId ? data.clients.find((c) => c.id === openClientId) : undefined;

  currentOfficeIdentity = data?.officeIdentity ?? { name: "", logo: "" };
  if (data?.locked) {
    if (showAdmin && data.isAdmin) {
      return <AdminPanel data={data} token={token} onClose={() => setShowAdmin(false)} />;
    }
    if (data.needsSetup) {
      return <SetupScreen data={data} onToken={saveToken} onDemo={enterDemoMode} />;
    }
    if (data.subscriptionExpired) {
      return (
        <div dir="rtl" lang="ar" className="flex min-h-dvh-safe items-center justify-center bg-[var(--bg)] px-4">
          <div className="w-full max-w-md rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
            <h1 className="text-2xl font-extrabold text-[var(--text)]">سالات مدة الاشتراك</h1>
            <p className="mt-3 text-lg font-semibold leading-relaxed text-[var(--dim)]">{data.subscriptionMessage}</p>
            <button type="button" className={`${primaryBtn} mt-5 w-full`} onClick={() => logout.mutate()}>خروج</button>
            <DemoEntryButton onDemo={enterDemoMode} />
          </div>
        </div>
      );
    }
    return (
      <LoginScreen data={data} onToken={saveToken} onAdmin={() => setShowAdmin(true)} onDemo={enterDemoMode} />
    );
  }
  if (showAdmin && data?.isAdmin) {
    return <AdminPanel data={data} token={token} onClose={() => setShowAdmin(false)} />;
  }
  if (data?.account?.mustChangePassword) {
    return <MustChangePasswordScreen data={data} token={token} />;
  }

  return (
    <div dir="rtl" lang="ar" className="min-h-dvh-safe bg-[var(--bg)]">
      <PrintReviewGate />
      <SafeAreaTopScrim backgroundColor="#061e44" />

      <header className="baron-header sticky top-0 z-30 px-4 pb-2 pt-safe">
        <div className="baron-header-inner relative mx-auto flex w-full max-w-2xl items-center gap-3">
          <img src={data?.officeIdentity?.logo || "/logo-baron-law.png"} alt="" aria-hidden="true" draggable={false}
            className="baron-header-logo" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[1.12rem] font-extrabold leading-tight text-[var(--brass)]">
              {data?.officeIdentity?.name
                ? data.officeIdentity.name
                : data?.office && !data.office.isOwner
                  ? `مكتب ${data.office.ownerName}`
                  : data?.account
                    ? `مكتب ${data.account.name}`
                    : "دليل المحامي والكتّاب"}
            </p>
            <p className="whitespace-nowrap text-[0.82rem] font-semibold text-[var(--dim)]">محاماة · استشارات · مرافعة</p>
            <span className="baron-header-rule" aria-hidden="true" />
          </div>
          {data?.account && (
            <>
              <button type="button" aria-label="التنبيهات، الآجال والمهام المستعجلة"
                onClick={() => { setOpenCaseId(null); setOpenClientId(null); setTab("deadlines"); }}
                className="baron-header-circle">
                <Icon d={I.bell} size={25} />
                {(() => {
                  const n = (data.notifications || []).filter((x) => !x.readAt).length
                    + (data.deadlines || []).filter((d) => !d.done && !d.handledAt && isPastDue(d.date, d.time)).length;
                  return n > 0 ? (
                    <span className="baron-badge">{n}</span>
                  ) : null;
                })()}
              </button>
              <button type="button" onClick={() => setShowSettings(true)} aria-label="حسابي والمزيد"
                className="baron-header-avatar">
                <span aria-hidden="true">{(data.account.name || "ب").trim().charAt(0)}</span>
                {data.isAdmin && data.pendingCount > 0 && (
                  <span aria-label={`${data.pendingCount} طلبات كيتسناو الموافقة`} className="baron-badge">
                    {data.pendingCount}
                  </span>
                )}
              </button>
            </>
          )}
        </div>
      </header>

      <main className="baron-main mx-auto max-w-2xl px-3.5 pb-36 pt-1.5">
        {demo && (
          <section aria-label="وضع الديمو" className="mt-3 rounded-3xl border-2 border-[var(--brass)] bg-[var(--brass-bg)] p-4">
            <p className="text-lg font-extrabold text-[var(--text)]">وضع الديمو — معلومات مثال وهمية</p>
            <p className="mt-1 text-base font-semibold leading-relaxed text-[var(--text)]">
              كل زر خدام: زيد وعدل وحيد وجرب الأتعاب والفريق والحسابات، وحتى مساعد AI
              التجريبي لتحت على اليسار. الحفظ كيبقى غير في
              هاد الجهاز، وما كيمس حتى بيانات ولا حسابات حقيقية. رمز الأتعاب في الديمو:{" "}
              <span dir="ltr" className="font-extrabold">{DEMO_FEES_PIN}</span>
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className={`${primaryBtn} flex-1`} onClick={exitDemoMode}>
                <Icon d={I.back} size={20} /> خرج من الديمو
              </button>
              <button type="button" className={`${ghostBtn} flex-1`} onClick={resetDemoMode}>
                <Icon d={I.check} size={20} /> رجع معلومات المثال كيف كانت
              </button>
            </div>
          </section>
        )}
        {data && !data.locked && (
          <PendingRequestsBanner data={data} token={token} onOpenAdmin={() => setShowAdmin(true)} />
        )}
        {data?.account?.passwordNoticeAt && (
          <p className="mt-3 rounded-2xl bg-[var(--brass-bg)] px-4 py-3 text-base font-bold text-[var(--text)]" role="alert">
            تبدلات كلمة السر ديالك نهار{" "}
            {new Date(data.account.passwordNoticeAt).toLocaleString("fr-MA")}
            {data.account.passwordNoticeBy ? ` من عند ${data.account.passwordNoticeBy}` : " من الإدارة"}.
            إلا ما طلبتيهاش تواصل مع الإدارة نيشان.
          </p>
        )}
        {query.isPending && (
          <p className="py-16 text-center text-xl font-semibold text-[var(--dim)]">كيتحمل…</p>
        )}
        {query.error && (
          <div className="py-16 text-center">
            <p className="text-xl font-bold text-[var(--danger)]">ما قدرناش نحملو المعلومات</p>
            <button type="button" className={`${ghostBtn} mx-auto mt-4`} onClick={() => query.refetch()}>
              عاود المحاولة
            </button>
          </div>
        )}
        {vp && data && (
          <>
            {openCase ? (
              <div className="baron-twopane">
                <div className="baron-pane-list"><CasesView vp={vp} /></div>
                <div className="baron-pane-detail"><CaseDetail vp={vp} caseRow={openCase} onBack={() => setOpenCaseId(null)} /></div>
              </div>
            ) : openClient ? (
              <div className="baron-twopane">
                <div className="baron-pane-list"><ClientsView vp={vp} /></div>
                <div className="baron-pane-detail"><ClientDetail vp={vp} client={openClient} onBack={() => setOpenClientId(null)} /></div>
              </div>
            ) : tab === "today" ? (
              <><div className="baron-mobile-only"><TodayView vp={vp} /></div><DesktopDashboard vp={vp} /></>
            ) : tab === "planning" ? (
              <PlanningView vp={vp} />
            ) : tab === "deadlines" ? (
              <DeadlinesView vp={vp} />
            ) : tab === "cases" ? (
              <CasesView vp={vp} />
            ) : tab === "clients" ? (
              <ClientsView vp={vp} />
            ) : tab === "archive" ? (
              <ArchiveView vp={vp} />
            ) : tab === "docs" ? (
              <DocumentsView vp={vp} />
            ) : (
              <TasksView vp={vp} />
            )}
          </>
        )}
        <p className="mx-auto mt-10 max-w-md text-center text-sm leading-relaxed text-[var(--dim)]">
          هاد التطبيق أداة مساعدة مستقلة لتنظيم المكتب، ما كيمثلش وزارة العدل ولا
          المحاكم. الروابط الخارجية كتحل المصدر الرسمي مباشرة.
        </p>
      </main>

      {data?.account && (
        <nav aria-label="التنقل" className="baron-bottom-nav">
          <div className="baron-nav-brand" aria-hidden="true">
            <img src={data?.officeIdentity?.logo || "/logo-baron-law.png"} alt="" />
            <span><strong>BARON</strong><small>AVOCAT · CABINET</small><small>مكتب المحاماة</small></span>
          </div>
          <button type="button" aria-current={tab === "today" && !openCase && !openClient ? "page" : undefined}
            onClick={() => { setOpenCaseId(null); setOpenClientId(null); setTab("today"); }}
            className={`baron-nav-item ${tab === "today" && !openCase && !openClient ? "baron-nav-active" : ""}`}>
            <Icon d={I.home} size={25} /><span>الرئيسية<small className="baron-nav-fr">Tableau de bord</small></span>
          </button>
          <button type="button" aria-current={tab === "cases" ? "page" : undefined}
            onClick={() => { setOpenCaseId(null); setOpenClientId(null); setTab("cases"); }}
            className={`baron-nav-item ${tab === "cases" || openCase ? "baron-nav-active" : ""}`}>
            <Icon d={I.folder} size={25} /><span>الملفات<small className="baron-nav-fr">Dossiers</small></span>
          </button>
          <button type="button" aria-label="زيد جديد" onClick={() => setSheet({ kind: "addMenu" })}
            className="baron-nav-centre">
            <Icon d={I.scale} size={34} />
          </button>
          <button type="button" aria-current={tab === "planning" ? "page" : undefined}
            onClick={() => { setOpenCaseId(null); setOpenClientId(null); setTab("planning"); }}
            className={`baron-nav-item ${tab === "planning" ? "baron-nav-active" : ""}`}>
            <span className="relative"><Icon d={I.calendar} size={25} />
              {(() => { const n = data ? activeSessions(data).filter((x) => x.date === today && !x.done).length : 0;
                return n > 0 ? <span className="baron-badge baron-badge-nav">{n}</span> : null; })()}
            </span><span>الجلسات<small className="baron-nav-fr">Audiences</small></span>
          </button>
          {([
            ["clients", I.users, "الموكّلين"], ["deadlines", I.bell, "الآجال"],
            ["docs", I.file, "الوثائق"], ["archive", I.archive, "الأرشيف"],
            ["tasks", I.checkSquare, "المهام"],
          ] as const).map(([t, icon, label]) => (
            <button key={t} type="button" aria-current={tab === t ? "page" : undefined}
              onClick={() => { setOpenCaseId(null); setOpenClientId(null); setTab(t); }}
              className={`baron-nav-item baron-nav-desktop-only ${tab === t ? "baron-nav-active" : ""}`}>
              <Icon d={icon} size={25} /><span>{label}</span>
            </button>
          ))}
          <p className="baron-nav-hint" aria-hidden="true">Ctrl + K للبحث</p>
          <button type="button" aria-label="حسابي والمزيد" onClick={() => setShowSettings(true)}
            className="baron-nav-item">
            <Icon d={I.user} size={25} /><span>حسابي<small className="baron-nav-fr">Paramètres</small></span>
          </button>
        </nav>
      )}

{/* مساعد AI: تجربة ديمو فقط، كيجاوب محليا من معلومات المثال الوهمية. */}
      {demo && data && !data.locked && vp && (
        <DemoAiAssistant data={data} today={today} openCase={vp.openCase} />
      )}


      {showSettings && data?.account && (
        <SettingsPage
          data={data}
          token={token}
          mode={mode}
          switchMode={switchMode}
          onClose={() => setShowSettings(false)}
          onOpenAdmin={() => setShowAdmin(true)}
          onOpenTeam={() => setShowTeam(true)}
          onOpenGuide={() => setShowGuide(true)}
          onOpenTerms={() => setShowTerms(true)}
          onLogout={() => logout.mutate()}
          logoutPending={logout.isPending}
          onGoTab={(t) => { setShowSettings(false); setOpenCaseId(null); setOpenClientId(null); setTab(t); }}
        />
      )}
      {showTerms && <TermsPage onClose={() => setShowTerms(false)} />}
      {showGuide && <GuidePage onClose={() => setShowGuide(false)} />}
      {showTeam && data && vp && (
        <TeamPage
          data={data}
          token={token}
          onClose={() => setShowTeam(false)}
          confirmDelete={vp.confirmDelete}
        />
      )}

      {viewer && vp && data && (() => {
        const file = data.files.find((f) => f.id === viewer.fileId);
        if (!file) return null;
        const group = viewer.groupIds
          .map((id) => data.files.find((f) => f.id === id))
          .filter((f): f is ClientFile => !!f);
        return (
          <FileViewer
            vp={vp}
            file={file}
            group={group.length > 0 ? group : [file]}
            onClose={() => setViewer(null)}
            onNavigate={(next) =>
              setViewer({ fileId: next.id, groupIds: viewer.groupIds })
            }
          />
        );
      })()}

      {sheet && data && (
        <Sheet
          title={
            sheet.kind === "client"
              ? sheet.client
                ? "عدل الموكّل"
                : "موكّل جديد"
              : sheet.kind === "case"
                ? sheet.caseRow
                  ? "عدل الملف"
                  : "ملف جديد"
                : sheet.kind === "session"
                  ? sheet.session
                    ? "عدل الجلسة"
                    : "جلسة جديدة"
                  : sheet.kind === "task"
                    ? sheet.task
                      ? "عدل المهمة"
                      : "مهمة جديدة"
                    : sheet.kind === "document"
                      ? sheet.doc
                        ? "عدل الوثيقة"
                        : "وثيقة جديدة"
                      : sheet.kind === "upload"
                        ? "زيد وثيقة لأرشيف الموكّل"
                        : sheet.kind === "templatePicker"
                          ? "اختار النموذج"
                          : sheet.kind === "template"
                            ? (templateByKey(sheet.templateKey)?.title ?? "نموذج إداري")
                            : sheet.kind === "fileEdit"
                              ? "عدل الوثيقة المصورة"
                              : sheet.kind === "completeTask"
                                ? "ساليت المهمة"
                                : "شنو بغيتي تزيد؟"
          }
          onClose={() => setSheet(null)}
        >
          {sheet.kind === "client" && (
            <ClientForm client={sheet.client} token={token} onClose={() => setSheet(null)} />
          )}
          {sheet.kind === "case" && (
            <CaseForm
              data={data}
              caseRow={sheet.caseRow}
              presetClientId={sheet.clientId}
              today={today}
              token={token}
              onClose={() => setSheet(null)}
              onCreated={(id) => setOpenCaseId(id)}
            />
          )}
          {sheet.kind === "session" && (
            <SessionForm
              caseId={sheet.caseId}
              session={sheet.session}
              today={today}
              token={token}
              onClose={() => setSheet(null)}
            />
          )}
          {sheet.kind === "task" && (
            <TaskForm
              data={data}
              task={sheet.task}
              presetDate={sheet.date}
              presetCaseId={sheet.caseId}
              today={today}
              token={token}
              onClose={() => setSheet(null)}
            />
          )}
          {sheet.kind === "document" && (
            <DocumentForm caseId={sheet.caseId} doc={sheet.doc} token={token} onClose={() => setSheet(null)} />
          )}
          {sheet.kind === "upload" && (
            <UploadForm
              data={data}
              presetClientId={sheet.clientId}
              presetCaseId={sheet.caseId}
              token={token}
              onClose={() => setSheet(null)}
              onDone={(clientId) => {
                const stayOnCase = !!sheet.caseId;
                setSheet(null);
                if (!stayOnCase) {
                  setOpenCaseId(null);
                  setOpenClientId(clientId);
                }
              }}
            />
          )}
          {sheet.kind === "templatePicker" && (
            <TemplatePickerList
              onPick={(templateKey) =>
                setSheet({
                  kind: "template",
                  templateKey,
                  clientId: sheet.clientId,
                  caseId: sheet.caseId,
                })
              }
            />
          )}
          {sheet.kind === "template" && (
            <TemplateForm
              data={data}
              templateKey={sheet.templateKey}
              presetClientId={sheet.clientId}
              presetCaseId={sheet.caseId}
              savedId={sheet.savedId}
              today={today}
              token={token}
              onClose={() => setSheet(null)}
            />
          )}
          {sheet.kind === "fileEdit" && (
            <FileEditForm data={data} file={sheet.file} token={token} onClose={() => setSheet(null)} />
          )}
          {sheet.kind === "completeTask" && (
            <CompleteTaskForm task={sheet.task} token={token} onClose={() => setSheet(null)} />
          )}
          {sheet.kind === "addMenu" && (
            <div className="flex flex-col gap-3">
              <button type="button" className={primaryBtn} onClick={() => setSheet({ kind: "task" })}>
                <Icon d={I.checkSquare} /> مهمة / موعد جديد
              </button>
              <button type="button" className={primaryBtn} onClick={() => setSheet({ kind: "case" })}>
                <Icon d={I.folder} /> ملف قضية جديد
              </button>
              <button type="button" className={primaryBtn} onClick={() => setSheet({ kind: "client" })}>
                <Icon d={I.users} /> موكّل جديد
              </button>
              <button type="button" className={primaryBtn} onClick={() => setSheet({ kind: "upload" })}>
                <Icon d={I.archive} /> زيد وثيقة للأرشيف
              </button>
              <button type="button" className={primaryBtn} onClick={() => setSheet({ kind: "templatePicker" })}>
                <Icon d={I.file} /> نموذج إداري (تصريح، مقال، شكاية…)
              </button>
            </div>
          )}
        </Sheet>
      )}

      {confirm && (
        <Sheet title="متأكد؟" onClose={() => setConfirm(null)}>
          <p className="text-xl font-semibold text-[var(--text)]">{confirm.label}</p>
          <p className="mt-1 text-base text-[var(--dim)]">هادشي ما غاديش يقدر يرجع.</p>
          {confirm.requireReason && (
            <Field label="علاش غادي تحيدو؟ * (يتسجل في سجل التغييرات: شكون، إمتى، وعلاش)">
              <input aria-label="سبب الحذف" className={inputCls} value={confirmReason}
                onChange={(e) => setConfirmReason(e.target.value)}
                placeholder="مثال: تسجل بالغلط / تأجل بقرار المحكمة" />
            </Field>
          )}
          <FormError msg={confirmErr} />
          <div className="mt-5 flex gap-3">
            <button
              type="button"
              className="flex min-h-14 flex-1 items-center justify-center rounded-2xl bg-[var(--danger)] px-5 text-lg font-bold text-white"
              onClick={async () => {
                try {
                  if (confirm.requireReason && !confirmReason.trim()) {
                    setConfirmErr("خاص سبب الحذف يتسجل في سجل التغييرات");
                    return;
                  }
                  await confirm.fn(confirmReason.trim());
                  invalidate();
                  setConfirm(null);
                } catch (e) {
                  setConfirmErr(e instanceof Error ? e.message : "وقع مشكل، عاود المحاولة");
                }
              }}
            >
              أيه، حيد
            </button>
            <button type="button" className={`${ghostBtn} min-h-14 flex-1 text-lg`} onClick={() => setConfirm(null)}>
              لا، خليه
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
