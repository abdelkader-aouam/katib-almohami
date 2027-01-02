// مساعد AI — تجربة ديمو فقط.
// كيجاوب محليا من معلومات المثال الوهمية ديال وضع الديمو بوحدها:
// حتى طلب ما كيمشي للسيرفر ولا لأي خدمة AI خارجية، وحتى بيانات
// حقيقية ما كتدخل هنا. النسخة الحقيقية (بموديل AI) خاصها قرار
// وموافقة على الكلفة وحماية الداتا قبل ما تتبنى.
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Data } from "./api";
import { demoActive } from "./demo";
import { TEMPLATES, TEMPLATE_CATEGORIES } from "./templates";

const norm = (s: string) =>
  s
    .replace(/[٠-٩]/g, (c) => String("٠١٢٣٤٥٦٧٨٩".indexOf(c)))
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase()
    .trim();

const dayOffset = (today: string, offset: number) => {
  const d = new Date(`${today}T12:00:00`);
  d.setDate(d.getDate() + offset);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const fmtDay = (key: string) =>
  new Date(`${key}T12:00:00`).toLocaleDateString("ar-MA", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

export interface AiAnswer {
  text: string;
  caseId?: number;
}

/** جواب محلي من بيانات الديمو فقط — بلا شبكة، بلا موديل خارجي. */
export function answerDemoAi(question: string, data: Data, today: string): AiAnswer {
  const q = norm(question);
  const clientName = (id: number) => data.clients.find((c) => c.id === id)?.name ?? "موكّل مثال";
  const caseLabel = (caseId: number) => {
    const c = data.cases.find((x) => x.id === caseId);
    return c ? `${c.subject} — ${clientName(c.clientId)}` : "ملف مثال";
  };
  const active = data.cases.filter((c) => !c.archived);
  const sessionsOn = (day: string) =>
    data.sessions
      .filter((s) => s.date === day && !s.done && active.some((c) => c.id === s.caseId))
      .sort((a, b) => a.time.localeCompare(b.time));
  const tasksOn = (day: string) =>
    data.tasks.filter((t) => t.date === day && !t.done).sort((a, b) => a.time.localeCompare(b.time));
  const deadlinesOn = (day: string) =>
    data.deadlines.filter((d) => d.date === day && !d.done && !d.handledAt);

  const dayPlan = (day: string, label: string): AiAnswer => {
    const ss = sessionsOn(day);
    const ts = tasksOn(day);
    const ds = deadlinesOn(day);
    if (!ss.length && !ts.length && !ds.length)
      return { text: `${label} (${fmtDay(day)}) ما عندك حتى جلسة ولا مهمة ولا أجل في معلومات المثال. نهار خاوي — تقدر تراجع الملفات النشيطة (${active.length}).` };
    const lines = [`${label} (${fmtDay(day)}) عندك:`];
    for (const s of ss) lines.push(`• جلسة مع ${s.time} في ${s.courtroom}: ${caseLabel(s.caseId)}`);
    for (const d of ds) lines.push(`• أجل ${d.kind} مع ${d.time}: ${caseLabel(d.caseId)}${d.note ? ` — ${d.note}` : ""}`);
    for (const t of ts) lines.push(`• مهمة مع ${t.time}: ${t.title}${t.place ? ` (${t.place})` : ""}`);
    return { text: lines.join("\n"), caseId: ss[0]?.caseId ?? ds[0]?.caseId };
  };

  // غدا / اليوم
  if (/غدا|غداً|tomorrow/.test(q)) return dayPlan(dayOffset(today, 1), "غدا");
  if (/اليوم|today|شنو عندي/.test(q) && !/ملف|نموذج|نماذج/.test(q)) return dayPlan(today, "اليوم");

  // تلخيص ملف: بالاسم إلا تذكر، وإلا أول ملف نشيط عندو جلسة جاية
  if (/لخص|ملخص|الملف|ملف/.test(q)) {
    const named =
      active.find((c) => norm(c.subject).split(" ").some((w) => w.length > 3 && q.includes(w))) ??
      active.find((c) => q.includes(norm(clientName(c.clientId)).split(" ")[0]));
    const c =
      named ??
      active
        .map((x) => ({ x, next: data.sessions.filter((s) => s.caseId === x.id && !s.done && s.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0] }))
        .sort((a, b) => (a.next?.date ?? "9999").localeCompare(b.next?.date ?? "9999"))[0]?.x ??
      active[0];
    if (!c) return { text: "ما كاين حتى ملف نشيط في معلومات المثال دابا." };
    const next = data.sessions
      .filter((s) => s.caseId === c.id && !s.done && s.date >= today)
      .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`))[0];
    const missing = data.documents.filter((d) => d.caseId === c.id && d.status === "missing");
    const last = [...c.updates].sort((a, b) => b.createdAt - a.createdAt)[0];
    const lines = [
      `ملخص الملف (مثال وهمي): ${c.subject}`,
      `• الموكّل: ${clientName(c.clientId)} — ضد ${c.opponent}`,
      `• المحكمة: ${c.court}، ${c.chamber} — المرحلة: ${c.stage} (${c.caseType})`,
      `• رقم الملف: ${c.caseNumber}`,
      next
        ? `• الجلسة الجاية: ${fmtDay(next.date)} مع ${next.time} في ${next.courtroom}`
        : "• ما كاينة حتى جلسة جاية مسجلة لهاد الملف",
      last ? `• آخر مستجد: ${last.action}` : "• ما كاين حتى مستجد مسجل",
      missing.length
        ? `• وثائق ناقصة: ${missing.map((d) => d.name).join("، ")}`
        : "• حتى وثيقة ما ناقصة في هاد الملف",
    ];
    return { text: lines.join("\n"), caseId: c.id };
  }

  // النماذج
  if (/نموذج|نماذج|مذكره|مذكرة|وثيقه|وثيقة/.test(q)) {
    const hits = TEMPLATES.filter((t) => norm(`${t.title} ${t.hint}`).split(" ").some((w) => w.length > 3 && q.includes(w))).slice(0, 5);
    if (hits.length && !/شنو|شحال|كل/.test(q))
      return {
        text: `لقيت ليك ${hits.length} نموذج قريب من سؤالك من أصل ${TEMPLATES.length}:\n${hits.map((t) => `• ${t.title} — ${t.hint}`).join("\n")}\nحل قسم «النماذج والوثائق» واختار النموذج، وغادي يعمر ببيانات الموكّل.`,
      };
    const cats = TEMPLATE_CATEGORIES.map(
      (cat) => `• ${cat.label}: ${TEMPLATES.filter((t) => t.category === cat.key).length}`,
    );
    return {
      text: `عندك ${TEMPLATES.length} نموذج واجد في التطبيق:\n${cats.join("\n")}\nسولني على نوع معين، بحال: «شنو عندك في الحجز؟» ولا حل قسم «النماذج والوثائق».`,
    };
  }

  // الآجال
  if (/اجل|آجال|اجال|استئناف|نقض|تعرض/.test(q)) {
    const soon = data.deadlines
      .filter((d) => !d.done && !d.handledAt)
      .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
    if (!soon.length) return { text: "ما كاين حتى أجل مفتوح في معلومات المثال." };
    return {
      text: `الآجال المفتوحة (${soon.length}):\n${soon
        .map((d) => `• ${d.date < today ? "⚠ فات: " : ""}${d.kind} — ${fmtDay(d.date)} مع ${d.time}: ${caseLabel(d.caseId)}`)
        .join("\n")}`,
      caseId: soon[0].caseId,
    };
  }

  // المهام
  if (/مهمه|مهام|خدمه|خدمة/.test(q)) {
    const open = data.tasks.filter((t) => !t.done).sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
    if (!open.length) return { text: "ما بقات حتى مهمة مفتوحة في معلومات المثال. برافو!" };
    return {
      text: `المهام المفتوحة (${open.length}):\n${open
        .map((t) => `• ${t.date < today ? "⚠ فاتت: " : ""}${fmtDay(t.date)} مع ${t.time}: ${t.title}`)
        .join("\n")}`,
    };
  }

  // الجلسات الجاية
  if (/جلسه|جلسات|محكمه/.test(q)) {
    const next = data.sessions
      .filter((s) => !s.done && s.date >= today && active.some((c) => c.id === s.caseId))
      .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`))
      .slice(0, 5);
    if (!next.length) return { text: "ما كاينة حتى جلسة جاية في معلومات المثال." };
    return {
      text: `الجلسات الجاية:\n${next.map((s) => `• ${fmtDay(s.date)} مع ${s.time} في ${s.courtroom}: ${caseLabel(s.caseId)}`).join("\n")}`,
      caseId: next[0].caseId,
    };
  }

  // الوثائق الناقصة
  if (/ناقص|ناقصه/.test(q)) {
    const missing = data.documents.filter((d) => d.status === "missing");
    if (!missing.length) return { text: "حتى وثيقة ما ناقصة في معلومات المثال." };
    return {
      text: `الوثائق الناقصة (${missing.length}):\n${missing.map((d) => `• ${d.name} — ${caseLabel(d.caseId)}`).join("\n")}`,
      caseId: missing[0].caseId,
    };
  }

  // الموكّلين
  if (/موكل|موكّل|زبون|كليان/.test(q)) {
    return {
      text: `عندك ${data.clients.length} موكّل مثال و${active.length} ملف نشيط:\n${data.clients
        .map((cl) => `• ${cl.name}: ${active.filter((c) => c.clientId === cl.id).length} ملف نشيط`)
        .join("\n")}`,
    };
  }

  if (/سلام|اهلا|مرحبا|صباح|مساء/.test(q))
    return { text: "سلام! أنا مساعد AI في وضع الديمو، كنجاوب غير من معلومات المثال الوهمية. جرب تسولني: «شنو عندي غدا؟» ولا «لخص ليا الملف»." };

  return {
    text: "في هاد التجربة كنفهم أسئلة على خدمة المكتب من معلومات المثال: «شنو عندي غدا؟»، «لخص ليا الملف»، «شنو النماذج؟»، «الآجال القريبة»، «المهام»، «الوثائق الناقصة». النسخة الحقيقية بموديل AI غادي تفهم كثر — ولكن خاصها قرار على الكلفة وحماية الداتا أولاً.",
  };
}

const SUGGESTIONS = ["شنو عندي غدا؟", "لخص ليا الملف", "شنو النماذج؟", "الآجال القريبة", "الوثائق الناقصة"];

interface Msg {
  from: "user" | "ai";
  text: string;
  caseId?: number;
}

export function DemoAiAssistant({
  data,
  today,
  openCase,
}: {
  data: Data;
  today: string;
  openCase: (id: number) => void;
}) {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return new URLSearchParams(window.location.search).get("ai") === "1";
    } catch {
      return false;
    }
  });
  const [msgs, setMsgs] = useState<Msg[]>([
    {
      from: "ai",
      text: "سلام! أنا مساعد AI — تجربة ديمو. كنجاوب غير من معلومات المثال الوهمية ديال هاد الديمو، وحتى حاجة ما كتتصيفط لبرا. سولني على غدا، ولا على ملف، ولا على النماذج.",
    },
  ]);
  const [input, setInput] = useState("");
  const [typing, setTyping] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [msgs, typing, open]);

  // حماية مزدوجة: المساعد ما يبان غير في الديمو، وخا يتنادى عليه من بلاصة أخرى.
  if (!demoActive()) return null;

  const ask = (raw: string) => {
    const q = raw.trim();
    if (!q || typing) return;
    setMsgs((m) => [...m, { from: "user", text: q }]);
    setInput("");
    setTyping(true);
    window.setTimeout(() => {
      const a = answerDemoAi(q, data, today);
      setMsgs((m) => [...m, { from: "ai", text: a.text, caseId: a.caseId }]);
      setTyping(false);
    }, 650);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask(input);
  };

  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="حل مساعد AI — تجربة ديمو"
        className="fixed bottom-28 left-3 z-50 flex min-h-14 items-center gap-2 rounded-full border-2 border-[var(--brass)] bg-[var(--surface)] px-4 text-base font-extrabold text-[var(--text)] shadow-2xl lg:bottom-6"
      >
        <span aria-hidden="true" className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-lg text-[var(--on-accent)]">✦</span>
        مساعد AI · ديمو
      </button>
    );

  return (
    <section
      aria-label="مساعد AI — تجربة ديمو"
      className="fixed inset-x-3 bottom-24 z-50 mx-auto flex max-h-[72dvh] w-auto max-w-xl flex-col overflow-hidden rounded-3xl border-2 border-[var(--brass)] bg-[var(--surface)] shadow-2xl lg:bottom-6 lg:left-6 lg:right-auto lg:w-[26rem]"
    >
      <header className="flex items-center gap-3 border-b border-[var(--border)] bg-[var(--surface-alt)] px-4 py-3">
        <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-xl text-[var(--on-accent)]">✦</span>
        <div className="min-w-0 flex-1">
          <p className="text-lg font-extrabold leading-tight text-[var(--text)]">مساعد AI — تجربة ديمو</p>
          <p className="text-sm font-semibold leading-snug text-[var(--dim)]">
            كيجاوب غير من معلومات المثال الوهمية · حتى حاجة ما كتتصيفط لبرا
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="سد مساعد AI"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-xl font-bold text-[var(--text)]"
        >
          ×
        </button>
      </header>

      <div ref={scrollRef} className="flex min-h-40 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4" aria-live="polite">
        {msgs.map((m, i) => (
          <div key={i} className={m.from === "user" ? "self-start" : "self-end"}>
            <div
              className={
                m.from === "user"
                  ? "max-w-[85%] whitespace-pre-line rounded-3xl rounded-bl-md bg-[var(--accent)] px-4 py-3 text-base font-semibold leading-relaxed text-[var(--on-accent)]"
                  : "max-w-[92%] whitespace-pre-line rounded-3xl rounded-br-md bg-[var(--surface-alt)] px-4 py-3 text-base font-semibold leading-relaxed text-[var(--text)]"
              }
            >
              {m.text}
            </div>
            {m.from === "ai" && m.caseId ? (
              <button
                type="button"
                onClick={() => {
                  openCase(m.caseId!);
                  setOpen(false);
                }}
                className="mt-2 min-h-11 rounded-full border border-[var(--brass)] px-4 text-base font-bold text-[var(--brass)]"
              >
                حل هاد الملف
              </button>
            ) : null}
          </div>
        ))}
        {typing && (
          <p className="self-end rounded-3xl rounded-br-md bg-[var(--surface-alt)] px-4 py-3 text-base font-bold text-[var(--dim)]">
            كيكتب…
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2 px-4 pb-2">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => ask(s)}
            className="min-h-11 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-base font-bold text-[var(--text)]"
          >
            {s}
          </button>
        ))}
      </div>

      <form onSubmit={submit} className="flex gap-2 border-t border-[var(--border)] px-4 py-3">
        <input
          aria-label="سول مساعد AI ديال الديمو"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="سول: شنو عندي غدا؟"
          className="min-h-12 min-w-0 flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 text-base font-semibold text-[var(--text)]"
        />
        <button
          type="submit"
          className="min-h-12 shrink-0 rounded-2xl bg-[var(--accent)] px-5 text-base font-extrabold text-[var(--on-accent)]"
        >
          صيفط
        </button>
      </form>
    </section>
  );
}
