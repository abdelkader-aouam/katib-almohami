/* استخراج آخر إجراء وتاريخ الجلسة الجاية من نص صفحة نتيجة mahakim.ma
   اللي كتقراه الابليكاسيو من DOM المعروض قدام الكاتب.
   الاستخراج اقتراح فقط: الكاتب كيراجع ويوافق قبل أي حفظ. */

export interface MahakimProposal {
  action: string;
  nextSessionDate: string; // YYYY-MM-DD ولا خاوية
  rawText: string;
}

const DATE_RE = /(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})/g;

function toIso(d: string, m: string, y: string): string {
  const dd = Number(d), mm = Number(m), yy = Number(y);
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12 || yy < 2000 || yy > 2100) return "";
  return `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function datesIn(line: string): string[] {
  const out: string[] = [];
  for (const match of line.matchAll(DATE_RE)) {
    const iso = toIso(match[1], match[2], match[3]);
    if (iso) out.push(iso);
  }
  return out;
}

const SESSION_WORDS = ["الجلسة المقبلة", "الجلسة القادمة", "تاريخ الجلسة", "جلسة", "audience", "prochaine audience"];
const ACTION_WORDS = ["آخر إجراء", "اخر اجراء", "الإجراء", "الاجراء", "المآل", "المال", "القرار", "نوع الإجراء", "procédure", "dernière procédure"];

function clean(line: string): string {
  return line.replace(/\s+/g, " ").replace(/^[:：\-–|]+/, "").trim();
}

export function parseMahakimText(raw: string, today = new Date()): MahakimProposal {
  const rawText = (raw ?? "").slice(0, 20000);
  const lines = rawText.split(/\r?\n/).map(clean).filter(Boolean);
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  /* تاريخ الجلسة الجاية: سطر فيه كلمة جلسة وتاريخ، وإلا أقرب تاريخ مستقبلي */
  let nextSessionDate = "";
  for (const line of lines) {
    if (SESSION_WORDS.some((w) => line.includes(w))) {
      const ds = datesIn(line).filter((d) => d >= todayKey);
      if (ds.length) { nextSessionDate = ds.sort()[0]; break; }
    }
  }
  if (!nextSessionDate) {
    const future = lines.flatMap(datesIn).filter((d) => d > todayKey).sort();
    if (future.length) nextSessionDate = future[0];
  }

  /* آخر إجراء: قيمة بعد عنوان إجراء/مآل، في نفس السطر ولا السطر اللي بعدو */
  let action = "";
  for (let i = 0; i < lines.length && !action; i++) {
    const line = lines[i];
    const word = ACTION_WORDS.find((w) => line.includes(w));
    if (!word) continue;
    const after = clean(line.slice(line.indexOf(word) + word.length));
    if (after.length >= 4 && !datesIn(after).length) action = after;
    else if (lines[i + 1] && lines[i + 1].length >= 4 && !ACTION_WORDS.some((w) => lines[i + 1].includes(w))) {
      action = clean(lines[i + 1].replace(DATE_RE, ""));
    }
  }
  /* إلا ما تلقى عنوان: آخر سطر فيه تاريخ ماضي ونص وصفي (صف إجراء في جدول) */
  if (!action) {
    const rows = lines
      .map((line) => ({ line, ds: datesIn(line).filter((d) => d <= todayKey) }))
      .filter((r) => r.ds.length && clean(r.line.replace(DATE_RE, "")).length >= 8);
    if (rows.length) {
      rows.sort((a, b) => b.ds.sort().at(-1)!.localeCompare(a.ds.sort().at(-1)!));
      action = clean(rows[0].line.replace(DATE_RE, ""));
    }
  }

  return { action: action.slice(0, 300), nextSessionDate, rawText };
}
