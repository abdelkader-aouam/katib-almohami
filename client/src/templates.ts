/* Administrative document templates (Morocco): official-form sheets the
   clerk fills once from the client's saved data, then prints and files.
   These are requests/declarations the person signs themselves — never a
   forged official certificate. UI labels are Darija; the sheet itself is
   formal administrative Arabic, as the administrations expect. */

export type FieldType = "text" | "textarea" | "date" | "select";
export type AutoKey =
  | "fullName"
  | "firstName"
  | "lastName"
  | "cin"
  | "address"
  | "phone"
  | "caseSubject"
  | "caseNumber"
  | "court"
  | "opponent"
  | "today";

export interface TemplateField {
  key: string;
  label: string;
  type?: FieldType;
  options?: string[];
  placeholder?: string;
  auto?: AutoKey;
  /** Remembered on this device (city, lawyer name…) so it is typed once. */
  remember?: boolean;
  rows?: number;
}

export interface SheetData {
  header: string[];
  title: string;
  subtitle?: string;
  meta: [string, string][];
  paragraphs: string[];
  closing: string[];
  placeDate: string;
  signatureLabel: string;
  stampLabel?: string;
}

export type TemplateCategory =
  | "court"
  | "enforcement"
  | "family"
  | "admin"
  | "contracts";

export const TEMPLATE_CATEGORIES: { key: TemplateCategory; label: string }[] = [
  { key: "court", label: "المحكمة والقضايا" },
  { key: "enforcement", label: "التنفيذ والحجز والإنذارات" },
  { key: "family", label: "الأسرة والحالة المدنية" },
  { key: "admin", label: "المقاطعة والإدارات" },
  { key: "contracts", label: "عقود والتزامات بين الناس" },
];

export function categoryLabel(key: TemplateCategory): string {
  return TEMPLATE_CATEGORIES.find((c) => c.key === key)?.label ?? key;
}

export interface DocTemplate {
  key: string;
  title: string;
  hint: string;
  guide: string;
  category: TemplateCategory;
  /** Extra Darija search words so the clerk finds it however he types it. */
  keywords: string;
  fields: TemplateField[];
  build: (values: Record<string, string>) => SheetData;
}

const BLANK = "................................";
function v(values: Record<string, string>, key: string): string {
  const raw = (values[key] ?? "").trim();
  return raw || BLANK;
}
function has(values: Record<string, string>, key: string): boolean {
  return !!(values[key] ?? "").trim();
}
const fmtDate = new Intl.DateTimeFormat("ar-MA-u-nu-latn", {
  day: "numeric",
  month: "long",
  year: "numeric",
});
function dateAr(values: Record<string, string>, key: string): string {
  const raw = (values[key] ?? "").trim();
  if (!raw) return BLANK;
  const [y = 1970, m = 1, d = 1] = raw.split("-").map(Number);
  if (!y || !m || !d) return raw;
  return fmtDate.format(new Date(y, m - 1, d));
}
function placeDate(values: Record<string, string>): string {
  return `حُرّر بـ${v(values, "city")}، بتاريخ: ${dateAr(values, "docDate")}`;
}

const identityFields: TemplateField[] = [
  { key: "fullName", label: "الاسم الكامل (الشخصي والعائلي)", auto: "fullName" },
  { key: "cin", label: "رقم بطاقة التعريف الوطنية (CIN)", auto: "cin" },
  { key: "address", label: "العنوان", auto: "address" },
  { key: "phone", label: "رقم الهاتف", auto: "phone" },
];
const cityDateFields: TemplateField[] = [
  { key: "city", label: "المدينة (فين غادي توقع)", remember: true, placeholder: "مثال: الرباط" },
  { key: "docDate", label: "تاريخ الوثيقة", type: "date", auto: "today" },
];
const caseFields: TemplateField[] = [
  { key: "caseNumber", label: "رقم الملف", auto: "caseNumber" },
  { key: "court", label: "المحكمة", auto: "court", placeholder: "مثال: المحكمة الابتدائية بالرباط" },
];

function identityMeta(values: Record<string, string>): [string, string][] {
  const rows: [string, string][] = [
    ["الاسم الكامل", v(values, "fullName")],
    ["رقم بطاقة التعريف الوطنية", v(values, "cin")],
    ["العنوان", v(values, "address")],
  ];
  if (has(values, "phone")) rows.push(["رقم الهاتف", v(values, "phone")]);
  return rows;
}

/* ---------- factory for the many "طلب إلى …" sheets ----------
   Most court/administration papers share one shape: header, title,
   addressee, identity table, body, closing, place/date, signature.
   The factory keeps each new template to its own fields and wording. */
interface RequestConfig {
  key: string;
  title: string;
  hint: string;
  guide: string;
  category: TemplateCategory;
  keywords: string;
  docTitle?: string;
  /** Specific fields, after the identity fields. */
  fields?: TemplateField[];
  /** Include رقم الملف + المحكمة first. */
  caseFile?: boolean;
  /** Include المحكمة only (no case number yet). */
  courtOnly?: boolean;
  identity?: boolean;
  header?: (values: Record<string, string>) => string[];
  subtitle: (values: Record<string, string>) => string;
  greeting?: string;
  meta?: (values: Record<string, string>) => [string, string][];
  body: (values: Record<string, string>) => string[];
  closing?: string[];
  signatureLabel?: string;
  stamp?: boolean;
}

const courtField: TemplateField = {
  key: "court",
  label: "المحكمة",
  auto: "court",
  placeholder: "مثال: المحكمة الابتدائية بالرباط",
};
const opponentField: TemplateField = {
  key: "opponent",
  label: "الخصم / الطرف الآخر",
  auto: "opponent",
};
const lawyerField: TemplateField = {
  key: "lawyerName",
  label: "الأستاذ المحامي (اختياري)",
  remember: true,
};
const attachmentsField: TemplateField = {
  key: "attachments",
  label: "المرفقات (اختياري)",
  type: "textarea",
  rows: 2,
  placeholder: "مثال: نسخة من الحكم، نسخة من بطاقة التعريف…",
};
const STAMP_LABEL =
  "مصادقة الإمضاء\n(خاتم وتوقيع المقاطعة / الملحقة الإدارية)";

function requestTemplate(cfg: RequestConfig): DocTemplate {
  return {
    key: cfg.key,
    title: cfg.title,
    hint: cfg.hint,
    guide: cfg.guide,
    category: cfg.category,
    keywords: cfg.keywords,
    fields: [
      ...(cfg.caseFile ? caseFields : cfg.courtOnly ? [courtField] : []),
      ...(cfg.identity === false ? [] : identityFields),
      ...(cfg.fields ?? []),
      ...cityDateFields,
    ],
    build: (values) => ({
      header: cfg.header
        ? cfg.header(values)
        : [
            "المملكة المغربية",
            ...(has(values, "court") ? [v(values, "court")] : []),
          ],
      title: cfg.docTitle ?? cfg.title,
      subtitle: cfg.subtitle(values),
      meta: [
        ...(cfg.identity === false ? [] : identityMeta(values)),
        ...(cfg.caseFile
          ? [["رقم الملف", v(values, "caseNumber")] as [string, string]]
          : []),
        ...(cfg.meta ? cfg.meta(values) : []),
      ],
      paragraphs: [cfg.greeting ?? "سيدي المحترم،", ...cfg.body(values)],
      closing: cfg.closing ?? [
        "وتقبلوا، سيدي، فائق عبارات التقدير والاحترام.",
      ],
      placeDate: placeDate(values),
      signatureLabel: cfg.signatureLabel ?? "الإمضاء",
      ...(cfg.stamp ? { stampLabel: STAMP_LABEL } : {}),
    }),
  };
}

/** Two-party papers (contracts, receipts, settlements). */
interface PartyConfig {
  key: string;
  title: string;
  hint: string;
  guide: string;
  keywords: string;
  fields?: TemplateField[];
  firstLabel: string;
  secondLabel: string;
  body: (values: Record<string, string>) => string[];
  stamp?: boolean;
}

function partyTemplate(cfg: PartyConfig): DocTemplate {
  return {
    key: cfg.key,
    title: cfg.title,
    hint: cfg.hint,
    guide: cfg.guide,
    category: "contracts",
    keywords: cfg.keywords,
    fields: [
      { key: "fullName", label: `${cfg.firstLabel}: الاسم الكامل`, auto: "fullName" },
      { key: "cin", label: `${cfg.firstLabel}: رقم بطاقة التعريف (CIN)`, auto: "cin" },
      { key: "address", label: `${cfg.firstLabel}: العنوان`, auto: "address" },
      { key: "party2Name", label: `${cfg.secondLabel}: الاسم الكامل` },
      { key: "party2Cin", label: `${cfg.secondLabel}: رقم بطاقة التعريف (CIN)` },
      { key: "party2Address", label: `${cfg.secondLabel}: العنوان (اختياري)` },
      ...(cfg.fields ?? []),
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية"],
      title: cfg.title,
      meta: [
        [cfg.firstLabel, `${v(values, "fullName")} — ب.ت.و: ${v(values, "cin")}`],
        [`عنوان ${cfg.firstLabel}`, v(values, "address")],
        [cfg.secondLabel, `${v(values, "party2Name")} — ب.ت.و: ${v(values, "party2Cin")}`],
        ...(has(values, "party2Address")
          ? [[`عنوان ${cfg.secondLabel}`, v(values, "party2Address")] as [string, string]]
          : []),
      ],
      paragraphs: cfg.body(values),
      closing: [],
      placeDate: placeDate(values),
      signatureLabel: `إمضاء ${cfg.firstLabel} / إمضاء ${cfg.secondLabel}`,
      ...(cfg.stamp ? { stampLabel: STAMP_LABEL } : {}),
    }),
  };
}

export const TEMPLATES: DocTemplate[] = [
  {
    key: "declaration-honneur",
    title: "تصريح بالشرف",
    hint: "للمقاطعة والإدارات، مع خانة مصادقة الإمضاء",
    category: "admin",
    keywords: "تصريح شرف مقاطعة مصادقة إمضاء",
    guide:
      "يطبع ويوقع قدام موظف المقاطعة مع بطاقة التعريف باش يصادقو على الإمضاء. كتب شنو كتصرح به بالضبط في خانة «موضوع التصريح».",
    fields: [
      ...identityFields,
      { key: "birthInfo", label: "المزداد(ة) بتاريخ وبـ (اختياري)", placeholder: "مثال: 12 مارس 1990 بالرباط" },
      { key: "profession", label: "المهنة (اختياري)" },
      {
        key: "subject",
        label: "موضوع التصريح (شنو كتصرح به؟)",
        type: "textarea",
        rows: 4,
        placeholder: "مثال: أنني لا أتوفر على أي دخل قار، وأنني المعيل الوحيد لأسرتي…",
      },
      { key: "purpose", label: "الجهة اللي غادي تقدم ليها (اختياري)", placeholder: "مثال: مصلحة الشؤون الاجتماعية" },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية"],
      title: "تصريح بالشرف",
      meta: [
        ...identityMeta(values),
        ...(has(values, "birthInfo")
          ? [["المزداد(ة)", v(values, "birthInfo")] as [string, string]]
          : []),
        ...(has(values, "profession")
          ? [["المهنة", v(values, "profession")] as [string, string]]
          : []),
      ],
      paragraphs: [
        `أنا الموقع(ة) أسفله، السيد(ة) ${v(values, "fullName")}، الحامل(ة) لبطاقة التعريف الوطنية رقم ${v(values, "cin")}، والساكن(ة) بـ${v(values, "address")}،`,
        "أُصرح بشرفي، وأتحمل كامل المسؤولية عن صحة ما يلي:",
        v(values, "subject"),
        has(values, "purpose")
          ? `وإثباتا لذلك، سُلّم هذا التصريح قصد الإدلاء به لدى ${v(values, "purpose")}، وحرر لاستعماله فيما يسمح به القانون.`
          : "وإثباتا لذلك، حُرّر هذا التصريح للإدلاء به لدى من يهمه الأمر، ولاستعماله فيما يسمح به القانون.",
      ],
      closing: [],
      placeDate: placeDate(values),
      signatureLabel: "إمضاء المصرح(ة)",
      stampLabel: "مصادقة الإمضاء\n(خاتم وتوقيع المقاطعة / الملحقة الإدارية)",
    }),
  },
  {
    key: "maqal",
    title: "مقال افتتاحي للدعوى",
    hint: "للمحكمة الابتدائية، باسم المحامي أو المعني",
    category: "court",
    keywords: "مقال دعوى محكمة ابتدائية مدعي مدعى عليه",
    guide:
      "يتقدم لكتابة الضبط بالمحكمة الابتدائية مع النسخ والمرفقات وأداء الرسوم القضائية. راجع الوقائع والطلبات مع المحامي قبل الإيداع.",
    fields: [
      { key: "court", label: "المحكمة", auto: "court", placeholder: "مثال: المحكمة الابتدائية بالرباط" },
      { key: "lawyerName", label: "الأستاذ المحامي (اختياري)", remember: true },
      { key: "barCity", label: "هيئة المحامين بـ (اختياري)", remember: true, placeholder: "مثال: الرباط" },
      ...identityFields,
      { key: "opponent", label: "المدعى عليه (الخصم)", auto: "opponent" },
      { key: "opponentAddress", label: "عنوان المدعى عليه" },
      { key: "subject", label: "موضوع الدعوى", auto: "caseSubject", placeholder: "مثال: أداء واجبات كراء" },
      {
        key: "facts",
        label: "الوقائع (شنو وقع، بالترتيب)",
        type: "textarea",
        rows: 6,
        placeholder: "اكتب الوقائع بتسلسل واضح مع التواريخ…",
      },
      {
        key: "requests",
        label: "الطلبات (شنو كنطلبو من المحكمة؟)",
        type: "textarea",
        rows: 4,
        placeholder: "مثال: الحكم على المدعى عليه بأداء مبلغ … درهم، مع الفوائد القانونية والنفاذ المعجل وتحميله الصائر.",
      },
      { key: "attachments", label: "المرفقات (اختياري)", type: "textarea", rows: 2, placeholder: "مثال: نسخة من العقد، محضر معاينة…" },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: [
        "المملكة المغربية",
        v(values, "court"),
        ...(has(values, "lawyerName")
          ? [`الأستاذ(ة) ${v(values, "lawyerName")} — محامٍ بهيئة ${v(values, "barCity")}`]
          : []),
      ],
      title: "مقال افتتاحي للدعوى",
      subtitle: `إلى السيد رئيس ${v(values, "court")}`,
      meta: [
        ["المدعي(ة)", `${v(values, "fullName")} — ب.ت.و: ${v(values, "cin")}`],
        ["عنوان المدعي(ة)", v(values, "address")],
        ...(has(values, "lawyerName")
          ? [["نائبه(ا)", `الأستاذ(ة) ${v(values, "lawyerName")}`] as [string, string]]
          : []),
        ["المدعى عليه", v(values, "opponent")],
        ["عنوان المدعى عليه", v(values, "opponentAddress")],
        ["موضوع الدعوى", v(values, "subject")],
      ],
      paragraphs: [
        "سيدي الرئيس المحترم،",
        "يتشرف المدعي(ة) بأن يعرض على أنظار محكمتكم الموقرة ما يلي:",
        "أولا: الوقائع",
        v(values, "facts"),
        "ثانيا: المناقشة والطلبات",
        "وحيث إن ما تقدم يبرر لجوء المدعي(ة) إلى محكمتكم الموقرة قصد إنصافه(ا)، فإنه(ا) يلتمس بكل احترام:",
        v(values, "requests"),
        ...(has(values, "attachments")
          ? [`المرفقات: ${v(values, "attachments")}`]
          : []),
      ],
      closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
      placeDate: placeDate(values),
      signatureLabel: has(values, "lawyerName") ? "إمضاء المحامي" : "إمضاء المدعي(ة)",
    }),
  },
  {
    key: "chikaya",
    title: "شكاية لوكيل الملك",
    hint: "شكاية رسمية للنيابة العامة بالمحكمة",
    category: "court",
    keywords: "شكاية وكيل الملك نيابة عامة مشتكي",
    guide:
      "تودع لدى كتابة النيابة العامة بالمحكمة الابتدائية (أو ترسل بالبريد المضمون) مع نسخة من بطاقة التعريف وكل ما يثبت الوقائع. احتفظ برقم الشكاية.",
    fields: [
      { key: "court", label: "المحكمة الابتدائية بـ", auto: "court", placeholder: "مثال: المحكمة الابتدائية بالرباط" },
      ...identityFields,
      { key: "accused", label: "المشتكى به", auto: "opponent" },
      { key: "accusedInfo", label: "معلومات على المشتكى به (عنوان/هاتف، اختياري)" },
      { key: "subject", label: "موضوع الشكاية", auto: "caseSubject", placeholder: "مثال: النصب والاحتيال" },
      {
        key: "facts",
        label: "الوقائع (شنو وقع، إمتى وفين)",
        type: "textarea",
        rows: 6,
        placeholder: "اكتب الوقائع بالتفصيل مع التواريخ والأماكن والشهود إن وجدوا…",
      },
      { key: "evidence", label: "الأدلة والمرفقات (اختياري)", type: "textarea", rows: 2 },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية", v(values, "court"), "النيابة العامة"],
      title: "شكاية",
      subtitle: `إلى السيد وكيل الملك لدى ${v(values, "court")}`,
      meta: [
        ["المشتكي(ة)", `${v(values, "fullName")} — ب.ت.و: ${v(values, "cin")}`],
        ["العنوان", v(values, "address")],
        ...(has(values, "phone") ? [["الهاتف", v(values, "phone")] as [string, string]] : []),
        ["المشتكى به", v(values, "accused")],
        ...(has(values, "accusedInfo")
          ? [["معلومات عنه", v(values, "accusedInfo")] as [string, string]]
          : []),
        ["الموضوع", v(values, "subject")],
      ],
      paragraphs: [
        "سيدي وكيل الملك المحترم،",
        "أتشرف بأن أتقدم إلى سيادتكم بهذه الشكاية، عارضا(ة) ما يلي:",
        v(values, "facts"),
        ...(has(values, "evidence") ? [`وأرفق لكم ما يثبت ذلك: ${v(values, "evidence")}`] : []),
        "لذلك، ألتمس من سيادتكم التفضل بإعطاء تعليماتكم قصد فتح بحث في الموضوع، ومتابعة المشتكى به طبقا للقانون، مع حفظ حقي في المطالبة بالحق المدني.",
      ],
      closing: ["وتقبلوا، سيدي وكيل الملك، فائق عبارات التقدير والاحترام."],
      placeDate: placeDate(values),
      signatureLabel: "إمضاء المشتكي(ة)",
    }),
  },
  {
    key: "demande-copie",
    title: "طلب نسخة حكم / وثيقة من ملف",
    hint: "لرئيس كتابة الضبط بالمحكمة",
    category: "court",
    keywords: "نسخة حكم شهادة عدم الطعن محضر جلسة كتابة الضبط",
    guide:
      "يتقدم لكتابة الضبط بالمحكمة اللي فيها الملف، مع بطاقة التعريف ورقم الملف. النسخة التنفيذية كتطلب بصيغة خاصة من المحامي.",
    fields: [
      ...caseFields,
      ...identityFields,
      {
        key: "docWanted",
        label: "شنو بغيتي بالضبط؟",
        type: "select",
        options: [
          "نسخة عادية من الحكم",
          "نسخة تنفيذية من الحكم",
          "شهادة بعدم الطعن",
          "نسخة من محضر الجلسة",
          "نسخة من وثيقة من الملف",
        ],
      },
      { key: "judgmentInfo", label: "معلومات الحكم (رقم/تاريخ، اختياري)" },
      { key: "partyRole", label: "الصفة في الملف", type: "select", options: ["طرف في الدعوى", "نائب عن الطرف", "محامٍ", "وكيل"] },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية", v(values, "court")],
      title: "طلب",
      subtitle: `إلى السيد رئيس كتابة الضبط بـ${v(values, "court")}`,
      meta: [
        ...identityMeta(values),
        ["رقم الملف", v(values, "caseNumber")],
        ["الصفة في الملف", v(values, "partyRole")],
        ["المطلوب", v(values, "docWanted")],
        ...(has(values, "judgmentInfo")
          ? [["معلومات الحكم", v(values, "judgmentInfo")] as [string, string]]
          : []),
      ],
      paragraphs: [
        "سيدي رئيس كتابة الضبط المحترم،",
        `ألتمس من سيادتكم التفضل بتمكيني من ${v(values, "docWanted")} المتعلقة بالملف رقم ${v(values, "caseNumber")} الرائج أمام ${v(values, "court")}، وذلك بصفتي ${v(values, "partyRole")}.`,
        "وأنا رهن إشارتكم لأداء الواجبات المستحقة وتقديم كل وثيقة تطلبونها.",
      ],
      closing: ["وتقبلوا، سيدي، فائق عبارات التقدير والاحترام."],
      placeDate: placeDate(values),
      signatureLabel: "الإمضاء",
    }),
  },
  {
    key: "demande-residence",
    title: "طلب شهادة السكنى",
    hint: "لقائد الملحقة الإدارية (المقاطعة)",
    category: "admin",
    keywords: "شهادة سكنى مقاطعة ملحقة قائد",
    guide:
      "يتقدم للملحقة الإدارية اللي تابعة ليها السكنى، مع بطاقة التعريف وما يثبت السكن (عقد كراء، فاتورة ماء/كهرباء…). الشهادة نفسها كتخرج من الإدارة.",
    fields: [
      ...identityFields,
      { key: "district", label: "الملحقة الإدارية / المقاطعة", placeholder: "مثال: الملحقة الإدارية أكدال" },
      { key: "since", label: "ساكن(ة) في العنوان منذ (اختياري)", placeholder: "مثال: سنة 2019" },
      { key: "purpose", label: "سبب الطلب (اختياري)", placeholder: "مثال: ملف إداري / تجديد بطاقة التعريف" },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية", "وزارة الداخلية", v(values, "district")],
      title: "طلب شهادة السكنى",
      subtitle: `إلى السيد قائد ${v(values, "district")}`,
      meta: identityMeta(values),
      paragraphs: [
        "سيدي القائد المحترم،",
        `ألتمس من سيادتكم التفضل بتمكيني من شهادة السكنى، إذ إنني أقطن بالعنوان المذكور أعلاه${has(values, "since") ? ` منذ ${v(values, "since")}` : ""}.`,
        ...(has(values, "purpose")
          ? [`وذلك قصد ${v(values, "purpose")}.`]
          : []),
        "وأرفق لكم الوثائق المثبتة للسكن، وأنا رهن إشارتكم لكل بحث أو معاينة ترونها ضرورية.",
      ],
      closing: ["وتقبلوا، سيدي القائد، فائق عبارات التقدير والاحترام."],
      placeDate: placeDate(values),
      signatureLabel: "الإمضاء",
    }),
  },
  {
    key: "wakala",
    title: "وكالة خاصة",
    hint: "توكيل شخص لقضاء غرض محدد، مع مصادقة الإمضاء",
    category: "contracts",
    keywords: "وكالة توكيل وكيل موكل مصادقة",
    guide:
      "توقع وتصادق على الإمضاء في المقاطعة ببطاقة تعريف الموكل. حدد الغرض بدقة، وزيد مدة الصلاحية إلا بغيتي.",
    fields: [
      { key: "fullName", label: "الموكل: الاسم الكامل", auto: "fullName" },
      { key: "cin", label: "الموكل: رقم بطاقة التعريف (CIN)", auto: "cin" },
      { key: "address", label: "الموكل: العنوان", auto: "address" },
      { key: "agentName", label: "الوكيل: الاسم الكامل" },
      { key: "agentCin", label: "الوكيل: رقم بطاقة التعريف (CIN)" },
      { key: "agentAddress", label: "الوكيل: العنوان (اختياري)" },
      {
        key: "mandate",
        label: "موضوع الوكالة (شنو غادي يدير الوكيل بالضبط؟)",
        type: "textarea",
        rows: 4,
        placeholder: "مثال: سحب نسخة من الحكم في الملف رقم … من المحكمة الابتدائية بـ…، والتوقيع على كل وثيقة لازمة لذلك.",
      },
      { key: "validity", label: "مدة الصلاحية (اختياري)", placeholder: "مثال: ثلاثة أشهر من تاريخ التوقيع" },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية"],
      title: "وكالة خاصة",
      meta: [
        ["الموكل(ة)", `${v(values, "fullName")} — ب.ت.و: ${v(values, "cin")}`],
        ["عنوان الموكل(ة)", v(values, "address")],
        ["الوكيل(ة)", `${v(values, "agentName")} — ب.ت.و: ${v(values, "agentCin")}`],
        ...(has(values, "agentAddress")
          ? [["عنوان الوكيل(ة)", v(values, "agentAddress")] as [string, string]]
          : []),
      ],
      paragraphs: [
        `أنا الموقع(ة) أسفله، السيد(ة) ${v(values, "fullName")}، الحامل(ة) لبطاقة التعريف الوطنية رقم ${v(values, "cin")}،`,
        `أُوكل بموجب هذا السيد(ة) ${v(values, "agentName")}، الحامل(ة) لبطاقة التعريف الوطنية رقم ${v(values, "agentCin")}، قصد القيام نيابة عني بما يلي:`,
        v(values, "mandate"),
        "وله(ا) في سبيل ذلك تقديم الطلبات، وتسلم الوثائق، والتوقيع على كل ما يلزم لإتمام هذا الغرض، وكل ما يقوم به(ا) في هذا الإطار يعد صادرا عني شخصيا.",
        ...(has(values, "validity")
          ? [`وتبقى هذه الوكالة صالحة لمدة ${v(values, "validity")}، ما لم يتم إلغاؤها كتابة قبل ذلك.`]
          : []),
      ],
      closing: [],
      placeDate: placeDate(values),
      signatureLabel: "إمضاء الموكل(ة)",
      stampLabel: "مصادقة الإمضاء\n(خاتم وتوقيع المقاطعة / الملحقة الإدارية)",
    }),
  },
  {
    key: "demande-report",
    title: "طلب تأجيل جلسة",
    hint: "لرئيس الهيئة / المحكمة، قبل الجلسة",
    category: "court",
    keywords: "تأجيل جلسة محكمة ملف",
    guide:
      "يتقدم لكتابة الضبط أو يقدم في الجلسة نفسها، مع سبب واضح. التأجيل كيبقى بيد المحكمة.",
    fields: [
      ...caseFields,
      ...identityFields,
      { key: "lawyerName", label: "الأستاذ المحامي (اختياري)", remember: true },
      { key: "sessionDate", label: "تاريخ الجلسة", type: "date" },
      { key: "reason", label: "سبب التأجيل", type: "textarea", rows: 3, placeholder: "مثال: قصد استكمال الوثائق / تعذر حضور الشاهد / مرض…" },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية", v(values, "court")],
      title: "طلب تأجيل جلسة",
      subtitle: `إلى السيد رئيس الهيئة بـ${v(values, "court")}`,
      meta: [
        ["الملف رقم", v(values, "caseNumber")],
        ["تاريخ الجلسة", dateAr(values, "sessionDate")],
        ["طالب التأجيل", `${v(values, "fullName")} — ب.ت.و: ${v(values, "cin")}`],
        ...(has(values, "lawyerName")
          ? [["نائبه(ا)", `الأستاذ(ة) ${v(values, "lawyerName")}`] as [string, string]]
          : []),
      ],
      paragraphs: [
        "سيدي الرئيس المحترم،",
        `ألتمس من محكمتكم الموقرة التفضل بتأجيل النظر في الملف رقم ${v(values, "caseNumber")}، المعين لجلسة ${dateAr(values, "sessionDate")}، وذلك للسبب التالي:`,
        v(values, "reason"),
        "وأتعهد بأن أكون جاهزا(ة) في الجلسة المقبلة دون طلب تأجيل آخر لنفس السبب.",
      ],
      closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
      placeDate: placeDate(values),
      signatureLabel: "الإمضاء",
    }),
  },
  {
    key: "demande-admin",
    title: "طلب إداري عام",
    hint: "لأي إدارة أو مصلحة، بصيغة رسمية مرتبة",
    category: "admin",
    keywords: "طلب إداري إدارة مصلحة عام",
    guide: "بدل الجهة والموضوع حسب الحاجة، واحتفظ بنسخة مختومة بخاتم التوصل من الإدارة.",
    fields: [
      { key: "recipient", label: "إلى السيد(ة)… (الجهة)", placeholder: "مثال: رئيس مصلحة الحالة المدنية" },
      { key: "administration", label: "الإدارة / المصلحة", placeholder: "مثال: جماعة الرباط" },
      ...identityFields,
      { key: "subject", label: "الموضوع", placeholder: "مثال: طلب نسخة كاملة من رسم الولادة" },
      {
        key: "body",
        label: "نص الطلب (شنو بغيتي وعلاش)",
        type: "textarea",
        rows: 5,
        placeholder: "اكتب الطلب بوضوح…",
      },
      { key: "attachments", label: "المرفقات (اختياري)", type: "textarea", rows: 2 },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية", v(values, "administration")],
      title: "طلب",
      subtitle: `إلى السيد(ة) ${v(values, "recipient")}`,
      meta: [...identityMeta(values), ["الموضوع", v(values, "subject")]],
      paragraphs: [
        "سيدي(تي) المحترم(ة)،",
        v(values, "body"),
        ...(has(values, "attachments")
          ? [`وتجدون رفقته: ${v(values, "attachments")}`]
          : []),
        "وأنا رهن إشارتكم لتقديم كل وثيقة إضافية ترونها ضرورية لدراسة هذا الطلب.",
      ],
      closing: ["وتقبلوا، سيدي(تي)، فائق عبارات التقدير والاحترام."],
      placeDate: placeDate(values),
      signatureLabel: "الإمضاء",
    }),
  },
  {
    key: "engagement",
    title: "التزام / تعهد",
    hint: "تعهد كتابي مع مصادقة الإمضاء",
    category: "contracts",
    keywords: "التزام تعهد مصادقة إمضاء",
    guide: "يوقع ويصادق على الإمضاء في المقاطعة. كتب الالتزام بدقة مع الأجل إلا كان.",
    fields: [
      ...identityFields,
      {
        key: "commitment",
        label: "نص الالتزام (بشنو كتلتزم؟)",
        type: "textarea",
        rows: 4,
        placeholder: "مثال: بأداء مبلغ … درهم لفائدة السيد … قبل تاريخ …",
      },
      { key: "beneficiary", label: "لفائدة (اختياري)" },
      ...cityDateFields,
    ],
    build: (values) => ({
      header: ["المملكة المغربية"],
      title: "التزام",
      meta: identityMeta(values),
      paragraphs: [
        `أنا الموقع(ة) أسفله، السيد(ة) ${v(values, "fullName")}، الحامل(ة) لبطاقة التعريف الوطنية رقم ${v(values, "cin")}، والساكن(ة) بـ${v(values, "address")}،`,
        "ألتزم بموجب هذا التزاما صريحا ونهائيا بما يلي:",
        v(values, "commitment"),
        ...(has(values, "beneficiary")
          ? [`وذلك لفائدة ${v(values, "beneficiary")}.`]
          : []),
        "وأتحمل كامل المسؤولية عن تنفيذ هذا الالتزام، وحرر هذا التعهد للإدلاء به لدى من يهمه الأمر.",
      ],
      closing: [],
      placeDate: placeDate(values),
      signatureLabel: "إمضاء الملتزم(ة)",
      stampLabel: "مصادقة الإمضاء\n(خاتم وتوقيع المقاطعة / الملحقة الإدارية)",
    }),
  },
  /* ---------- المحكمة والقضايا ---------- */
  requestTemplate({
    key: "memoire",
    title: "مذكرة جوابية / تعقيبية",
    hint: "الرد على مذكرة الخصم في ملف جارٍ",
    guide:
      "تودع بكتابة الضبط في الملف قبل الجلسة، مع نسخة للخصم. راجع المضمون مع المحامي، خصوصا الدفوع والطلبات في الأخير.",
    category: "court",
    keywords: "مذكرة جوابية تعقيبية دفاع رد خصم",
    caseFile: true,
    fields: [
      opponentField,
      lawyerField,
      { key: "role", label: "الصفة في الملف", type: "select", options: ["المدعي(ة)", "المدعى عليه(ا)", "المستأنف(ة)", "المستأنف عليه(ا)"] },
      { key: "replyTo", label: "جوابا على (مذكرة الخصم بتاريخ…، اختياري)" },
      { key: "arguments", label: "الدفوع والمناقشة", type: "textarea", rows: 7, placeholder: "ناقش ادعاءات الخصم نقطة بنقطة، مع الإشارة للوثائق…" },
      { key: "requests", label: "الطلبات في الأخير", type: "textarea", rows: 3, placeholder: "مثال: الحكم برفض الطلب، وتحميل الخصم الصائر…" },
      attachmentsField,
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الصفة في الملف", v(values, "role")],
      ["الخصم", v(values, "opponent")],
      ...(has(values, "lawyerName") ? [["نائبه(ا)", `الأستاذ(ة) ${v(values, "lawyerName")}`] as [string, string]] : []),
    ],
    body: (values) => [
      `يتشرف ${v(values, "role")} بأن يتقدم إلى محكمتكم الموقرة بهذه المذكرة${has(values, "replyTo") ? ` جوابا على ${v(values, "replyTo")}` : ""}، عارضا(ة) ما يلي:`,
      v(values, "arguments"),
      "لذلك، يلتمس بكل احترام من محكمتكم الموقرة:",
      v(values, "requests"),
      ...(has(values, "attachments") ? [`المرفقات: ${v(values, "attachments")}`] : []),
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "maqal-urgent",
    title: "مقال استعجالي (قاضي المستعجلات)",
    hint: "للحالات المستعجلة: إيقاف أشغال، معاينة، تدبير مؤقت",
    guide:
      "يتقدم لقاضي المستعجلات بالمحكمة الابتدائية ملي كاين خطر مستعجل ما يقدرش يتسنى الحكم في الموضوع. الاستعجال خاصو يتبين في الوقائع، والمحامي يراجع المقال.",
    category: "court",
    keywords: "استعجالي مستعجلات تدبير مؤقت إيقاف أشغال",
    courtOnly: true,
    fields: [
      opponentField,
      { key: "opponentAddress", label: "عنوان الخصم" },
      { key: "subject", label: "موضوع الطلب المستعجل", auto: "caseSubject", placeholder: "مثال: إيقاف أشغال بناء بدون ترخيص" },
      { key: "facts", label: "الوقائع ووجه الاستعجال", type: "textarea", rows: 6, placeholder: "شنو وقع، وعلاش ما يقدرش يتسنى…" },
      { key: "requests", label: "التدبير المطلوب", type: "textarea", rows: 3, placeholder: "مثال: الأمر بإيقاف الأشغال فورا إلى حين البت في الموضوع…" },
      attachmentsField,
    ],
    subtitle: (values) => `إلى السيد قاضي المستعجلات بـ${v(values, "court")}`,
    greeting: "سيدي قاضي المستعجلات المحترم،",
    meta: (values) => [
      ["المدعى عليه", v(values, "opponent")],
      ["عنوانه", v(values, "opponentAddress")],
      ["الموضوع", v(values, "subject")],
    ],
    body: (values) => [
      "يتشرف المدعي(ة) بأن يعرض على أنظاركم ما يلي:",
      v(values, "facts"),
      "وحيث إن عنصر الاستعجال قائم، وإن التأخير من شأنه إلحاق ضرر يصعب تداركه، فإن المدعي(ة) يلتمس بكل احترام:",
      v(values, "requests"),
      ...(has(values, "attachments") ? [`المرفقات: ${v(values, "attachments")}`] : []),
    ],
    closing: ["وتقبلوا، سيدي قاضي المستعجلات، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "ordre-paiement",
    title: "طلب أمر بالأداء",
    hint: "لدين ثابت بوثيقة: شيك، كمبيالة، اعتراف بدين، فاتورة",
    guide:
      "يتقدم لرئيس المحكمة الابتدائية ملي الدين ثابت بوثيقة والمبلغ محدد. خاص الوثيقة الأصلية المثبتة للدين، والمحامي يأكد واش هاد المسطرة صالحة للحالة.",
    category: "court",
    keywords: "أمر بالأداء دين شيك كمبيالة فاتورة اعتراف",
    courtOnly: true,
    fields: [
      { key: "debtor", label: "المدين (اللي عليه الدين)", auto: "opponent" },
      { key: "debtorAddress", label: "عنوان المدين" },
      { key: "amount", label: "مبلغ الدين (بالدرهم)", placeholder: "مثال: 15000" },
      { key: "debtProof", label: "الوثيقة المثبتة للدين", placeholder: "مثال: شيك رقم … مسحوب على بنك … بتاريخ …" },
      { key: "debtCause", label: "سبب الدين (اختياري)", placeholder: "مثال: ثمن سلعة تسلمها ولم يؤد ثمنها" },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["المدين", v(values, "debtor")],
      ["عنوان المدين", v(values, "debtorAddress")],
      ["مبلغ الدين", `${v(values, "amount")} درهم`],
      ["سند الدين", v(values, "debtProof")],
    ],
    body: (values) => [
      `أتشرف بأن أتقدم إلى سيادتكم بطلب إصدار أمر بالأداء في مواجهة ${v(values, "debtor")}، الذي يدين لي بمبلغ ${v(values, "amount")} درهم${has(values, "debtCause") ? `، وهو ${v(values, "debtCause")}` : ""}.`,
      `والدين ثابت بموجب ${v(values, "debtProof")}، المرفقة أصلها بهذا الطلب، وقد حل أجل أدائه ولم يؤد رغم المطالبة.`,
      "لذلك، ألتمس من سيادتكم إصدار أمر بأداء المبلغ المذكور، مع الفوائد القانونية من تاريخ الاستحقاق، وتحميل المدين الصائر.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "appel",
    title: "تصريح باستئناف حكم",
    hint: "لاستئناف حكم ابتدائي، داخل الأجل القانوني",
    guide:
      "الأجل قصير وصارم (غالبا 30 يوما من التبليغ في المدني، وأقل في بعض المواد) — تأكد من الأجل مع المحامي قبل أي شيء. التصريح يودع بكتابة الضبط بالمحكمة اللي صدرات الحكم، مع نسخة منه وأداء الرسوم.",
    category: "court",
    keywords: "استئناف حكم طعن محكمة الاستئناف أجل",
    caseFile: true,
    fields: [
      opponentField,
      lawyerField,
      { key: "judgmentInfo", label: "الحكم المستأنف (رقم وتاريخ)", placeholder: "مثال: الحكم عدد 123 الصادر بتاريخ 5 يناير 2026" },
      { key: "notifiedDate", label: "تاريخ تبليغ الحكم (اختياري)", type: "date" },
      { key: "grounds", label: "أسباب الاستئناف باختصار (اختياري، تستكمل بمذكرة)", type: "textarea", rows: 4 },
    ],
    subtitle: (values) => `إلى السيد رئيس كتابة الضبط بـ${v(values, "court")}`,
    greeting: "سيدي رئيس كتابة الضبط المحترم،",
    meta: (values) => [
      ["المستأنف ضده", v(values, "opponent")],
      ["الحكم المستأنف", v(values, "judgmentInfo")],
      ...(has(values, "lawyerName") ? [["نائب المستأنف", `الأستاذ(ة) ${v(values, "lawyerName")}`] as [string, string]] : []),
    ],
    body: (values) => [
      `أصرح بموجب هذا أنني أستأنف ${v(values, "judgmentInfo")} الصادر في الملف رقم ${v(values, "caseNumber")} عن ${v(values, "court")}${has(values, "notifiedDate") ? `، والمبلغ إلي بتاريخ ${dateAr(values, "notifiedDate")}` : ""}.`,
      ...(has(values, "grounds")
        ? ["وأسس استئنافي على ما يلي:", v(values, "grounds")]
        : ["وسأدلي بأسباب الاستئناف في مذكرة لاحقة داخل الأجل القانوني."]),
      "ألتمس تسجيل هذا التصريح وإحالة الملف على محكمة الاستئناف المختصة، وأنا رهن إشارتكم لأداء الرسوم القضائية المستحقة.",
    ],
  }),
  requestTemplate({
    key: "opposition",
    title: "تصريح بالتعرض على حكم غيابي",
    hint: "ملي يصدر حكم غيابي ضد شخص ما توصلش بالاستدعاء",
    guide:
      "التعرض عندو أجل قصير من تاريخ التبليغ (غالبا 10 أيام في المدني) — تأكد مع المحامي. يودع التصريح بكتابة الضبط بالمحكمة اللي صدرات الحكم الغيابي.",
    category: "court",
    keywords: "تعرض حكم غيابي طعن تبليغ",
    caseFile: true,
    fields: [
      opponentField,
      lawyerField,
      { key: "judgmentInfo", label: "الحكم الغيابي (رقم وتاريخ)" },
      { key: "notifiedDate", label: "تاريخ تبليغ الحكم", type: "date" },
      { key: "grounds", label: "أسباب التعرض (علاش ما حضرتيش، والدفوع)", type: "textarea", rows: 4 },
    ],
    subtitle: (values) => `إلى السيد رئيس كتابة الضبط بـ${v(values, "court")}`,
    greeting: "سيدي رئيس كتابة الضبط المحترم،",
    meta: (values) => [
      ["المتعرض ضده", v(values, "opponent")],
      ["الحكم المتعرض عليه", v(values, "judgmentInfo")],
      ...(has(values, "lawyerName") ? [["نائب المتعرض", `الأستاذ(ة) ${v(values, "lawyerName")}`] as [string, string]] : []),
    ],
    body: (values) => [
      `أصرح بموجب هذا أنني أتعرض على ${v(values, "judgmentInfo")} الصادر غيابيا في حقي في الملف رقم ${v(values, "caseNumber")} عن ${v(values, "court")}، والمبلغ إلي بتاريخ ${dateAr(values, "notifiedDate")}.`,
      v(values, "grounds"),
      "لذلك، ألتمس قبول التعرض شكلا وموضوعا، وإلغاء الحكم الغيابي، والبت من جديد في الدعوى بعد استدعاء الطرفين بصفة قانونية.",
    ],
  }),
  requestTemplate({
    key: "expertise",
    title: "طلب إجراء خبرة",
    hint: "تعيين خبير: عقار، بناء، حساب، سيارة…",
    guide:
      "يقدم للمحكمة في الملف الجاري، أو لقاضي المستعجلات قبل الدعوى. حدد النقط اللي خاص الخبير يجاوب عليها، وأتعاب الخبرة كتسبق عادة من طالبها.",
    category: "court",
    keywords: "خبرة خبير معاينة عقار بناء تقدير ضرر",
    caseFile: true,
    fields: [
      opponentField,
      { key: "expertType", label: "نوع الخبرة", type: "select", options: ["خبرة عقارية", "خبرة في البناء والأشغال", "خبرة حسابية", "خبرة ميكانيكية (سيارة)", "خبرة طبية", "خبرة أخرى"] },
      { key: "mission", label: "مهمة الخبير (النقط المطلوب فحصها)", type: "textarea", rows: 4, placeholder: "مثال: معاينة العقار، تحديد المساحة، تقدير قيمة الأضرار…" },
      { key: "reason", label: "سبب طلب الخبرة", type: "textarea", rows: 3 },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الخصم", v(values, "opponent")],
      ["نوع الخبرة", v(values, "expertType")],
    ],
    body: (values) => [
      `ألتمس من محكمتكم الموقرة الأمر بإجراء ${v(values, "expertType")} في الملف رقم ${v(values, "caseNumber")}، وذلك للسبب التالي:`,
      v(values, "reason"),
      "وتعيين خبير محلف قصد القيام بالمهمة التالية:",
      v(values, "mission"),
      "مع حفظ حقي في التعقيب على تقرير الخبرة بعد إيداعه.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "temoin",
    title: "طلب الاستماع إلى شاهد",
    hint: "استدعاء شاهد في ملف جارٍ",
    guide:
      "يقدم للمحكمة قبل الجلسة مع الاسم الكامل للشاهد وعنوانه الصحيح، وشنو غادي يشهد به. الشاهد خاصو يكون عارف الوقائع بنفسو.",
    category: "court",
    keywords: "شاهد شهادة استدعاء استماع",
    caseFile: true,
    fields: [
      opponentField,
      { key: "witnessName", label: "اسم الشاهد الكامل" },
      { key: "witnessAddress", label: "عنوان الشاهد" },
      { key: "witnessCin", label: "بطاقة تعريف الشاهد (اختياري)" },
      { key: "testimony", label: "شنو غادي يشهد به؟", type: "textarea", rows: 3 },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الخصم", v(values, "opponent")],
      ["الشاهد", v(values, "witnessName")],
      ["عنوان الشاهد", v(values, "witnessAddress")],
    ],
    body: (values) => [
      `ألتمس من محكمتكم الموقرة استدعاء الشاهد ${v(values, "witnessName")}، الساكن بـ${v(values, "witnessAddress")}${has(values, "witnessCin") ? `، الحامل لبطاقة التعريف الوطنية رقم ${v(values, "witnessCin")}` : ""}، قصد الاستماع إلى شهادته في الملف رقم ${v(values, "caseNumber")}.`,
      "وسيشهد الشاهد على ما يلي:",
      v(values, "testimony"),
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "jonction",
    title: "طلب ضم ملفين",
    hint: "ملي جوج ملفات مرتبطين بنفس النزاع",
    guide: "يقدم للمحكمة اللي فيها الملفين، وخاص الارتباط يكون واضح: نفس الأطراف أو نفس الموضوع.",
    category: "court",
    keywords: "ضم ملفين ارتباط ملفات",
    caseFile: true,
    fields: [
      { key: "otherCase", label: "رقم الملف الثاني" },
      { key: "reason", label: "وجه الارتباط بين الملفين", type: "textarea", rows: 3 },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [["الملف الثاني", v(values, "otherCase")]],
    body: (values) => [
      `ألتمس من محكمتكم الموقرة ضم الملف رقم ${v(values, "otherCase")} إلى الملف رقم ${v(values, "caseNumber")}، لوجود ارتباط وثيق بينهما:`,
      v(values, "reason"),
      "وذلك تفاديا لصدور أحكام متناقضة، وحسن سير العدالة.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "audience",
    title: "طلب إدراج ملف في جلسة",
    hint: "تعيين تاريخ جلسة لملف واقف / بعد الخبرة",
    guide:
      "يتقدم لكتابة الضبط أو لرئيس الهيئة ملي الملف يكون جاهز وما تعيناتش ليه جلسة، مثلا بعد رجوع الخبرة أو التبليغ.",
    category: "court",
    keywords: "إدراج جلسة تعيين تاريخ ملف جاهز",
    caseFile: true,
    fields: [
      opponentField,
      { key: "reason", label: "سبب الطلب", type: "textarea", rows: 3, placeholder: "مثال: تم إيداع تقرير الخبرة بتاريخ … والملف أصبح جاهزا" },
    ],
    subtitle: (values) => `إلى السيد رئيس الهيئة بـ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [["الخصم", v(values, "opponent")]],
    body: (values) => [
      `ألتمس من سيادتكم التفضل بإدراج الملف رقم ${v(values, "caseNumber")} في أقرب جلسة، وذلك لما يلي:`,
      v(values, "reason"),
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "aide-juridique",
    title: "طلب المساعدة القضائية",
    hint: "الإعفاء من الرسوم والمحامي للي ما عندوش الإمكانيات",
    guide:
      "يتقدم لوكيل الملك بالمحكمة الابتدائية مع ما يثبت قلة الدخل (شهادة عدم العمل، شهادة السكنى…). إلا تقبل، كيتعين محامٍ وكيتعفى من الرسوم القضائية.",
    category: "court",
    keywords: "مساعدة قضائية إعفاء رسوم محامي مجاني فقر",
    courtOnly: true,
    fields: [
      { key: "caseSubjectWanted", label: "الدعوى / القضية المعنية", auto: "caseSubject", placeholder: "مثال: دعوى نفقة / شكاية نصب" },
      { key: "situation", label: "الوضعية المادية والعائلية", type: "textarea", rows: 4, placeholder: "مثال: بدون عمل، معيل لثلاثة أطفال، لا أتوفر على أي دخل قار…" },
      attachmentsField,
    ],
    header: (values) => ["المملكة المغربية", v(values, "court"), "النيابة العامة"],
    subtitle: (values) => `إلى السيد وكيل الملك لدى ${v(values, "court")}`,
    greeting: "سيدي وكيل الملك المحترم،",
    meta: (values) => [["القضية المعنية", v(values, "caseSubjectWanted")]],
    body: (values) => [
      `ألتمس من سيادتكم منحي المساعدة القضائية قصد ${v(values, "caseSubjectWanted")}، نظرا لوضعيتي المادية:`,
      v(values, "situation"),
      ...(has(values, "attachments") ? [`وأرفق لكم ما يثبت ذلك: ${v(values, "attachments")}`] : []),
      "لذلك، ألتمس تعيين محامٍ للدفاع عني وإعفائي من أداء الرسوم القضائية.",
    ],
    closing: ["وتقبلوا، سيدي وكيل الملك، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "correction",
    title: "طلب تصحيح خطأ مادي / تفسير حكم",
    hint: "غلط في الاسم أو الرقم أو مبلغ في الحكم",
    guide:
      "يتقدم للمحكمة اللي صدرات الحكم. التصحيح كيخص غير الأخطاء المادية (اسم، رقم، تاريخ)، ماشي تغيير منطوق الحكم.",
    category: "court",
    keywords: "تصحيح خطأ مادي تفسير حكم غلط اسم",
    caseFile: true,
    fields: [
      { key: "kind", label: "نوع الطلب", type: "select", options: ["تصحيح خطأ مادي", "تفسير حكم"] },
      { key: "judgmentInfo", label: "الحكم المعني (رقم وتاريخ)" },
      { key: "error", label: "الخطأ / الغموض وشنو هو الصحيح", type: "textarea", rows: 4, placeholder: "مثال: ورد في الحكم اسم «…» والصحيح هو «…» كما في بطاقة التعريف" },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["نوع الطلب", v(values, "kind")],
      ["الحكم المعني", v(values, "judgmentInfo")],
    ],
    body: (values) => [
      `ألتمس من محكمتكم الموقرة ${v(values, "kind")} بخصوص ${v(values, "judgmentInfo")} الصادر في الملف رقم ${v(values, "caseNumber")}، وذلك لما يلي:`,
      v(values, "error"),
      "لذلك، ألتمس إصدار حكم تصحيحي / تفسيري يرفع هذا الخطأ، مع التأشير به على أصل الحكم.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "retrait-docs",
    title: "طلب سحب وثائق أصلية من ملف",
    hint: "استرجاع الأصول بعد ما يسالي الملف",
    guide:
      "يتقدم لكتابة الضبط مع بطاقة التعريف. غالبا كيبقاو نسخ في الملف وكتسلم الأصول بتوقيع على التوصل.",
    category: "court",
    keywords: "سحب وثائق أصلية استرجاع أصول ملف",
    caseFile: true,
    fields: [
      { key: "docsWanted", label: "الوثائق الأصلية المطلوب سحبها", type: "textarea", rows: 3, placeholder: "مثال: أصل عقد الكراء، أصل الشيك رقم …" },
      { key: "reason", label: "سبب السحب (اختياري)", placeholder: "مثال: انتهاء القضية بحكم نهائي" },
    ],
    subtitle: (values) => `إلى السيد رئيس كتابة الضبط بـ${v(values, "court")}`,
    greeting: "سيدي رئيس كتابة الضبط المحترم،",
    body: (values) => [
      `ألتمس من سيادتكم تمكيني من سحب الوثائق الأصلية التالية من الملف رقم ${v(values, "caseNumber")} الرائج أمام ${v(values, "court")}:`,
      v(values, "docsWanted"),
      ...(has(values, "reason") ? [`وذلك بسبب ${v(values, "reason")}.`] : []),
      "وألتزم بترك نسخ منها بالملف، والتوقيع على محضر التسلم.",
    ],
  }),
  requestTemplate({
    key: "desistement",
    title: "تنازل عن دعوى / سحب شكاية",
    hint: "ملي يتصالحو الأطراف أو يتنازل المعني",
    guide:
      "يودع في الملف عند كتابة الضبط (الدعوى) أو النيابة العامة (الشكاية). في الشكايات، سحب الشكاية ما كيوقفش المتابعة دائما إلا في الجرائم اللي كتطلب شكاية — تأكد مع المحامي. يفضل مصادقة الإمضاء.",
    category: "court",
    keywords: "تنازل دعوى سحب شكاية صلح إسقاط",
    caseFile: true,
    fields: [
      opponentField,
      { key: "kind", label: "نوع التنازل", type: "select", options: ["التنازل عن الدعوى", "سحب الشكاية والتنازل عن المطالبة بالحق المدني", "التنازل عن الاستئناف"] },
      { key: "reason", label: "سبب التنازل (اختياري)", placeholder: "مثال: تم الصلح بين الطرفين وأدى الخصم ما عليه" },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الخصم", v(values, "opponent")],
      ["الموضوع", v(values, "kind")],
    ],
    body: (values) => [
      `أصرح بموجب هذا، وأنا في كامل قواي العقلية، بأنني أتنازل بصفة صريحة ونهائية عن ${v(values, "kind")} في الملف رقم ${v(values, "caseNumber")} الرائج أمام ${v(values, "court")} في مواجهة ${v(values, "opponent")}.`,
      ...(has(values, "reason") ? [`وذلك بسبب ${v(values, "reason")}.`] : []),
      "وألتمس الإشهاد لي بهذا التنازل وترتيب آثاره القانونية، مع تحملي ما يترتب عنه من صائر إن وجد.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
    signatureLabel: "إمضاء المتنازل(ة)",
    stamp: true,
  }),
  requestTemplate({
    key: "liberte",
    title: "طلب السراح المؤقت",
    hint: "للمعتقل احتياطيا في قضية جنحية — بمساعدة محامٍ",
    guide:
      "هاد الطلب حساس وكيقدمو المحامي عادة لقاضي التحقيق أو المحكمة. هاد النموذج غير مسودة للتحضير مع المحامي، ماشي بديل عليه.",
    category: "court",
    keywords: "سراح مؤقت إفراج معتقل احتياطي كفالة",
    caseFile: true,
    fields: [
      lawyerField,
      { key: "detainedSince", label: "معتقل منذ تاريخ", type: "date" },
      { key: "charges", label: "التهمة / موضوع المتابعة", auto: "caseSubject" },
      { key: "guarantees", label: "الضمانات (سكنى قارة، عمل، عائلة، تعهد بالحضور…)", type: "textarea", rows: 4 },
    ],
    subtitle: (values) => `إلى السيد قاضي التحقيق / رئيس ${v(values, "court")}`,
    greeting: "سيدي المحترم،",
    meta: (values) => [
      ["التهمة", v(values, "charges")],
      ["تاريخ الاعتقال", dateAr(values, "detainedSince")],
      ...(has(values, "lawyerName") ? [["الدفاع", `الأستاذ(ة) ${v(values, "lawyerName")}`] as [string, string]] : []),
    ],
    body: (values) => [
      `ألتمس من سيادتكم تمتيعي بالسراح المؤقت في الملف رقم ${v(values, "caseNumber")}، حيث إنني معتقل احتياطيا منذ ${dateAr(values, "detainedSince")} من أجل ${v(values, "charges")}.`,
      "وأقدم الضمانات التالية للحضور كلما طلب مني ذلك:",
      v(values, "guarantees"),
      "وأتعهد بالحضور أمام المحكمة في كل جلسة، وعدم مغادرة التراب الوطني إلا بإذن، وأنا مستعد لأداء كفالة مالية إن ارتأيتم ذلك.",
    ],
  }),
  requestTemplate({
    key: "constat",
    title: "طلب معاينة وإثبات حالة",
    hint: "بواسطة مفوض قضائي: أضرار، احتلال، أشغال…",
    guide:
      "يتقدم لرئيس المحكمة الابتدائية قصد تعيين مفوض قضائي يعاين الحالة ويحرر محضرا يصلح دليلا في الدعوى. صور الحالة حتى هي كتعاون.",
    category: "court",
    keywords: "معاينة إثبات حالة مفوض قضائي محضر أضرار",
    courtOnly: true,
    fields: [
      opponentField,
      { key: "place", label: "المكان المراد معاينته", placeholder: "مثال: الشقة الكائنة بـ…" },
      { key: "facts", label: "الحالة المراد إثباتها", type: "textarea", rows: 4, placeholder: "مثال: تسربات مائية من الشقة العلوية ألحقت أضرارا بالسقف والجدران…" },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الطرف الآخر", v(values, "opponent")],
      ["مكان المعاينة", v(values, "place")],
    ],
    body: (values) => [
      "ألتمس من سيادتكم تعيين مفوض قضائي قصد الانتقال إلى المكان المذكور أعلاه ومعاينة وإثبات الحالة التالية:",
      v(values, "facts"),
      "وتحرير محضر بذلك يسلم إلي قصد الإدلاء به عند الحاجة، مع أخذ صور فوتوغرافية إن أمكن.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "casier",
    title: "طلب نسخة من السجل العدلي",
    hint: "بطاقة السوابق رقم 3، من محكمة مكان الازدياد",
    guide:
      "تطلب من كتابة الضبط بالمحكمة الابتدائية التابع لها مكان الازدياد، أو عبر البوابة الإلكترونية للسجل العدلي. خاص بطاقة التعريف ونسخة من رسم الولادة في بعض الحالات.",
    category: "court",
    keywords: "سجل عدلي سوابق بطاقة رقم 3 حسن سيرة",
    courtOnly: true,
    fields: [
      { key: "birthInfo", label: "المزداد(ة) بتاريخ وبـ", placeholder: "مثال: 12 مارس 1990 بالرباط" },
      { key: "parents", label: "ابن(ة) … و… (اختياري)" },
      { key: "purpose", label: "سبب الطلب (اختياري)", placeholder: "مثال: ملف توظيف" },
    ],
    subtitle: (values) => `إلى السيد رئيس كتابة الضبط بـ${v(values, "court")}`,
    greeting: "سيدي رئيس كتابة الضبط المحترم،",
    meta: (values) => [
      ["المزداد(ة)", v(values, "birthInfo")],
      ...(has(values, "parents") ? [["النسب", v(values, "parents")] as [string, string]] : []),
    ],
    body: (values) => [
      `ألتمس من سيادتكم تمكيني من نسخة من السجل العدلي (بطاقة السوابق رقم 3) الخاصة بي${has(values, "purpose") ? `، وذلك قصد ${v(values, "purpose")}` : ""}.`,
      "وأرفق لكم نسخة من بطاقة التعريف الوطنية، وأنا رهن إشارتكم لأداء الواجبات المستحقة.",
    ],
  }),
  requestTemplate({
    key: "amende",
    title: "طلب إلغاء / تخفيض غرامة",
    hint: "غرامة قضائية أو إدارية، مع سبب واضح",
    guide:
      "يتقدم للجهة اللي فرضات الغرامة (محكمة أو إدارة) مع نسخة من محضر المخالفة أو الحكم. احترام آجال الطعن مهم — تأكد من الأجل المكتوب في التبليغ.",
    category: "court",
    keywords: "غرامة إلغاء تخفيض مخالفة طعن",
    fields: [
      { key: "authority", label: "الجهة اللي فرضات الغرامة", placeholder: "مثال: المحكمة الابتدائية بالرباط / مصلحة …" },
      { key: "fineInfo", label: "معلومات الغرامة (رقم المحضر/الملف والمبلغ)", placeholder: "مثال: محضر عدد …، غرامة 500 درهم" },
      { key: "reason", label: "سبب طلب الإلغاء / التخفيض", type: "textarea", rows: 4 },
    ],
    header: (values) => ["المملكة المغربية", v(values, "authority")],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "authority")}`,
    meta: (values) => [["الغرامة المعنية", v(values, "fineInfo")]],
    body: (values) => [
      `ألتمس من سيادتكم إلغاء / تخفيض الغرامة المتعلقة بـ${v(values, "fineInfo")}، وذلك للأسباب التالية:`,
      v(values, "reason"),
      "وأتعهد باحترام القانون مستقبلا، وأنا رهن إشارتكم لتقديم كل وثيقة تثبت ما تقدم.",
    ],
  }),
  requestTemplate({
    key: "permis",
    title: "طلب استرجاع رخصة سياقة / وثائق محجوزة",
    hint: "بعد أداء الغرامة أو انتهاء مدة السحب",
    guide:
      "يتقدم للجهة اللي حجزات الوثيقة (محكمة، مصلحة تسجيل السيارات…) مع وصل أداء الغرامة. إلا كان السحب بحكم قضائي، خاص ما يثبت تنفيذ الحكم.",
    category: "court",
    keywords: "استرجاع رخصة سياقة وثائق محجوزة بطاقة رمادية سحب",
    fields: [
      { key: "authority", label: "الجهة اللي عندها الوثيقة", placeholder: "مثال: المحكمة الابتدائية بـ… / مركز تسجيل السيارات بـ…" },
      { key: "docWanted", label: "الوثيقة المحجوزة", type: "select", options: ["رخصة السياقة", "البطاقة الرمادية", "شهادة التأمين", "وثيقة أخرى"] },
      { key: "docInfo", label: "رقم الوثيقة / معلومات الحجز", placeholder: "مثال: رخصة رقم …، حجزت بتاريخ … بمحضر عدد …" },
      { key: "proof", label: "ما يثبت التسوية (وصل أداء الغرامة…)", placeholder: "مثال: أديت الغرامة بتاريخ …، الوصل رفقته" },
    ],
    header: (values) => ["المملكة المغربية", v(values, "authority")],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "authority")}`,
    meta: (values) => [
      ["الوثيقة المطلوبة", v(values, "docWanted")],
      ["معلومات الحجز", v(values, "docInfo")],
    ],
    body: (values) => [
      `ألتمس من سيادتكم تمكيني من استرجاع ${v(values, "docWanted")} الخاصة بي، ${v(values, "docInfo")}.`,
      `وقد سويت وضعيتي: ${v(values, "proof")}.`,
      "لذلك، ألتمس تسليمي الوثيقة المذكورة، وأنا رهن إشارتكم لكل إجراء لازم.",
    ],
  }),
  /* ---------- التنفيذ والحجز والإنذارات ---------- */
  requestTemplate({
    key: "execution",
    title: "طلب تنفيذ حكم",
    hint: "فتح ملف تنفيذي عند كتابة الضبط / مأمور التنفيذ",
    guide:
      "خاص حكم نهائي أو مشمول بالنفاذ المعجل، مع النسخة التنفيذية وشهادة بعدم الطعن إلا طلبوها. التنفيذ كيبدا بتبليغ الحكم وإنذار المحكوم عليه بالأداء.",
    category: "enforcement",
    keywords: "تنفيذ حكم ملف تنفيذي نسخة تنفيذية مأمور",
    caseFile: true,
    fields: [
      { key: "debtor", label: "المحكوم عليه (المنفذ ضده)", auto: "opponent" },
      { key: "debtorAddress", label: "عنوان المحكوم عليه" },
      { key: "judgmentInfo", label: "الحكم المراد تنفيذه (رقم وتاريخ)" },
      { key: "amount", label: "المبلغ / مضمون التنفيذ", placeholder: "مثال: أداء 20000 درهم مع الصائر / إفراغ المحل" },
    ],
    subtitle: (values) => `إلى السيد رئيس كتابة الضبط بـ${v(values, "court")}`,
    greeting: "سيدي رئيس كتابة الضبط المحترم،",
    meta: (values) => [
      ["المنفذ ضده", v(values, "debtor")],
      ["عنوانه", v(values, "debtorAddress")],
      ["الحكم", v(values, "judgmentInfo")],
      ["مضمون التنفيذ", v(values, "amount")],
    ],
    body: (values) => [
      `ألتمس من سيادتكم فتح ملف تنفيذي قصد تنفيذ ${v(values, "judgmentInfo")} الصادر في الملف رقم ${v(values, "caseNumber")} عن ${v(values, "court")}، والقاضي بـ${v(values, "amount")} في مواجهة ${v(values, "debtor")}.`,
      "وأرفق لكم النسخة التنفيذية من الحكم، وألتمس تبليغه إلى المحكوم عليه وإنذاره بالتنفيذ داخل الأجل القانوني، ثم مباشرة إجراءات التنفيذ الجبري عند الامتناع.",
      "وأنا رهن إشارتكم لأداء مصاريف التنفيذ وتقديم كل وثيقة لازمة.",
    ],
  }),
  requestTemplate({
    key: "saisie",
    title: "طلب الحجز التحفظي",
    hint: "حجز أموال/عقار المدين قبل ما يهربهم",
    guide:
      "يتقدم لرئيس المحكمة الابتدائية ملي الدين ثابت أو مهدد بالضياع. خاص تحديد الأموال المراد حجزها (عقار برسمه، حساب بنكي، منقولات) وما يثبت الدين.",
    category: "enforcement",
    keywords: "حجز تحفظي مدين عقار حساب بنكي أموال",
    courtOnly: true,
    fields: [
      { key: "debtor", label: "المدين", auto: "opponent" },
      { key: "debtorAddress", label: "عنوان المدين" },
      { key: "amount", label: "مبلغ الدين (بالدرهم)" },
      { key: "debtProof", label: "ما يثبت الدين", placeholder: "مثال: اعتراف بدين مصادق على إمضائه بتاريخ …" },
      { key: "assets", label: "الأموال المراد حجزها", type: "textarea", rows: 3, placeholder: "مثال: العقار موضوع الرسم العقاري عدد … / الحساب البنكي لدى …" },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["المدين", v(values, "debtor")],
      ["عنوان المدين", v(values, "debtorAddress")],
      ["مبلغ الدين", `${v(values, "amount")} درهم`],
    ],
    body: (values) => [
      `ألتمس من سيادتكم الأمر بإجراء حجز تحفظي على أموال ${v(values, "debtor")} ضمانا لديني البالغ ${v(values, "amount")} درهم، الثابت بموجب ${v(values, "debtProof")}.`,
      "والأموال المراد حجزها هي:",
      v(values, "assets"),
      "وذلك خشية تهريب المدين لأمواله وضياع حقي، مع حفظ حقي في رفع دعوى المصادقة على الحجز داخل الأجل القانوني.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "mainlevee",
    title: "طلب رفع الحجز",
    hint: "بعد أداء الدين أو زوال سبب الحجز",
    guide:
      "يتقدم للمحكمة اللي أمرات بالحجز، مع ما يثبت الأداء أو زوال السبب (وصل، تنازل الدائن، حكم). إلا كان الحجز على عقار، خاص التبليغ للمحافظة العقارية.",
    category: "enforcement",
    keywords: "رفع الحجز إلغاء حجز تحفظي تنفيذي",
    caseFile: true,
    fields: [
      opponentField,
      { key: "seizureInfo", label: "معلومات الحجز (تاريخه، على شنو، بأمر من)", type: "textarea", rows: 3 },
      { key: "reason", label: "سبب رفع الحجز", type: "textarea", rows: 3, placeholder: "مثال: أديت الدين كاملا بتاريخ … والوصل رفقته" },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [["الدائن الحاجز", v(values, "opponent")]],
    body: (values) => [
      `ألتمس من محكمتكم الموقرة الأمر برفع الحجز الموقع في الملف رقم ${v(values, "caseNumber")}، وهو:`,
      v(values, "seizureInfo"),
      "وذلك لزوال سببه:",
      v(values, "reason"),
      "لذلك، ألتمس رفع الحجز وإشعار الجهات المعنية بذلك، مع تحميل من يجب الصائر.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "sursis",
    title: "طلب إيقاف التنفيذ",
    hint: "وقف تنفيذ حكم حتى يبت في الطعن",
    guide:
      "يتقدم عادة لمحكمة الاستئناف مع نسخة من مقال الاستئناف. خاص أسباب جدية وضرر يصعب تداركه، والمحامي يراجع الطلب حيث الأجل والشروط دقيقة.",
    category: "enforcement",
    keywords: "إيقاف تنفيذ وقف تنفيذ استئناف نفاذ معجل",
    caseFile: true,
    fields: [
      opponentField,
      lawyerField,
      { key: "judgmentInfo", label: "الحكم المراد إيقاف تنفيذه (رقم وتاريخ)" },
      { key: "reason", label: "أسباب الإيقاف والضرر المحتمل", type: "textarea", rows: 4 },
    ],
    subtitle: (values) => `إلى السيد الرئيس الأول / رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["المستأنف ضده", v(values, "opponent")],
      ["الحكم المعني", v(values, "judgmentInfo")],
      ...(has(values, "lawyerName") ? [["نائب الطالب", `الأستاذ(ة) ${v(values, "lawyerName")}`] as [string, string]] : []),
    ],
    body: (values) => [
      `ألتمس من سيادتكم الأمر بإيقاف تنفيذ ${v(values, "judgmentInfo")} الصادر في الملف رقم ${v(values, "caseNumber")}، إلى حين البت في الاستئناف المقدم ضده، وذلك للأسباب التالية:`,
      v(values, "reason"),
      "وإن تنفيذ الحكم قبل البت في الاستئناف من شأنه إلحاق ضرر بي يصعب تداركه، وأنا مستعد لتقديم كل ضمانة ترونها لازمة.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "sommation",
    title: "إنذار بالأداء / بالإخلاء",
    hint: "بواسطة مفوض قضائي قبل رفع الدعوى",
    guide:
      "الإنذار كيبلغو المفوض القضائي للمعني وكيحرر محضر تبليغ، وهو دليل مهم قبل دعوى الأداء أو الإفراغ. عطي للمفوض العنوان الصحيح ونسخة من العقد أو ما يثبت الدين.",
    category: "enforcement",
    keywords: "إنذار أداء إخلاء إفراغ كراء مفوض قضائي تبليغ",
    identity: true,
    fields: [
      { key: "target", label: "المنذر إليه (الاسم الكامل)", auto: "opponent" },
      { key: "targetAddress", label: "عنوان المنذر إليه" },
      { key: "kind", label: "نوع الإنذار", type: "select", options: ["إنذار بالأداء", "إنذار بالإخلاء والإفراغ", "إنذار بالقيام بعمل / الامتناع عنه"] },
      { key: "demand", label: "المطلوب بالضبط", type: "textarea", rows: 4, placeholder: "مثال: أداء واجبات كراء أشهر … بمبلغ … درهم / إخلاء المحل الكائن بـ…" },
      { key: "deadline", label: "الأجل الممنوح", placeholder: "مثال: خمسة عشر يوما من تاريخ التبليغ" },
    ],
    header: () => ["المملكة المغربية"],
    docTitle: "إنذار",
    subtitle: (values) => `إلى السيد(ة) ${v(values, "target")}`,
    greeting: "سيدي(تي) المحترم(ة)،",
    meta: (values) => [
      ["المنذر إليه", v(values, "target")],
      ["عنوانه", v(values, "targetAddress")],
      ["موضوع الإنذار", v(values, "kind")],
    ],
    body: (values) => [
      `أوجه إليكم هذا الإنذار بواسطة مفوض قضائي قصد مطالبتكم بما يلي:`,
      v(values, "demand"),
      `وأمنحكم أجلا قدره ${v(values, "deadline")} للاستجابة لهذا الإنذار، وإلا سأضطر إلى اللجوء إلى القضاء للمطالبة بحقوقي كاملة، مع تحميلكم الصائر والتعويض عن الضرر.`,
      "وقد أعذر من أنذر، والسلام.",
    ],
    closing: [],
    signatureLabel: "إمضاء المنذر(ة)",
  }),
  requestTemplate({
    key: "voyage",
    title: "طلب رفع المنع من السفر",
    hint: "ملي يكون منع من مغادرة التراب الوطني بسبب قضية",
    guide:
      "يتقدم للجهة اللي أصدرات المنع (وكيل الملك، قاضي التحقيق، المحكمة) مع ما يثبت تسوية الوضعية أو سبب السفر المستعجل. المحامي يأكد الجهة المختصة حسب الملف.",
    category: "enforcement",
    keywords: "منع سفر رفع منع مغادرة تراب وطني جواز",
    caseFile: true,
    fields: [
      { key: "banInfo", label: "معلومات المنع (تاريخه وسببه إن عرف)", type: "textarea", rows: 2 },
      { key: "reason", label: "سبب طلب الرفع", type: "textarea", rows: 4, placeholder: "مثال: تمت تسوية الدين / علاج مستعجل بالخارج بشهادة طبية…" },
    ],
    subtitle: (values) => `إلى السيد وكيل الملك / رئيس ${v(values, "court")}`,
    greeting: "سيدي المحترم،",
    body: (values) => [
      `ألتمس من سيادتكم رفع المنع من السفر الصادر في حقي في إطار الملف رقم ${v(values, "caseNumber")}، وهو:`,
      v(values, "banInfo"),
      "وذلك للأسباب التالية:",
      v(values, "reason"),
      "وأتعهد بالحضور كلما طلب مني ذلك، وأنا رهن إشارتكم لتقديم كل ضمانة ترونها لازمة.",
    ],
  }),
  /* ---------- الأسرة والحالة المدنية ---------- */
  requestTemplate({
    key: "divorce-accord",
    title: "طلب الطلاق الاتفاقي",
    hint: "طلاق بالتراضي بين الزوجين، لقسم قضاء الأسرة",
    guide:
      "يتقدم لقسم قضاء الأسرة بالمحكمة الابتدائية مع عقد الزواج وبطائق التعريف واتفاق مكتوب على النفقة والحضانة والزيارة إلا كانو أطفال. المحكمة كتحاول الصلح أولا، والمحامي يعاون في صياغة الاتفاق.",
    category: "family",
    keywords: "طلاق اتفاقي تراضي أسرة زوجة زوج",
    courtOnly: true,
    fields: [
      { key: "spouse", label: "الزوج(ة) الآخر(ى) (الاسم الكامل)", auto: "opponent" },
      { key: "spouseCin", label: "بطاقة تعريف الزوج(ة) الآخر(ى)" },
      { key: "marriageInfo", label: "عقد الزواج (رقم وتاريخ ومكان)", placeholder: "مثال: عقد عدد … بتاريخ … بمدينة …" },
      { key: "children", label: "الأطفال (الأسماء والأعمار، أو: بدون أطفال)", type: "textarea", rows: 2 },
      { key: "agreement", label: "الاتفاق على النفقة والحضانة والزيارة والمتعة", type: "textarea", rows: 4, placeholder: "اكتب ما اتفق عليه الطرفان بالتفصيل…" },
    ],
    subtitle: (values) => `إلى السيد رئيس قسم قضاء الأسرة بـ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الزوج(ة) الآخر(ى)", `${v(values, "spouse")} — ب.ت.و: ${v(values, "spouseCin")}`],
      ["عقد الزواج", v(values, "marriageInfo")],
      ["الأطفال", v(values, "children")],
    ],
    body: (values) => [
      `نتقدم إلى محكمتكم الموقرة بطلب الإذن بتوثيق الطلاق الاتفاقي بيننا، نحن الموقعين أسفله، المرتبطين بعقد الزواج ${v(values, "marriageInfo")}، وذلك بعد استحالة استمرار الحياة الزوجية رغم محاولات الصلح.`,
      "وقد اتفقنا على ما يلي:",
      v(values, "agreement"),
      "لذلك، نلتمس من محكمتكم الموقرة الإذن بتوثيق هذا الطلاق الاتفاقي، مع الإشهاد على الاتفاق المذكور أعلاه.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
    signatureLabel: "إمضاء الزوج / إمضاء الزوجة",
  }),
  requestTemplate({
    key: "chiqaq",
    title: "طلب التطليق للشقاق",
    hint: "مقال تطليق بسبب الشقاق، لقسم قضاء الأسرة",
    guide:
      "يتقدم لقسم قضاء الأسرة مع عقد الزواج. المحكمة كتدير محاولة صلح بحضور الحكمين، وكتحكم بالمستحقات (المتعة، نفقة العدة، السكنى، نفقة الأطفال). المحامي مهم في هاد الملف.",
    category: "family",
    keywords: "تطليق شقاق طلاق أسرة مستحقات متعة",
    courtOnly: true,
    fields: [
      { key: "spouse", label: "الزوج(ة) المدعى عليه(ا)", auto: "opponent" },
      { key: "spouseAddress", label: "عنوان الزوج(ة) المدعى عليه(ا)" },
      { key: "marriageInfo", label: "عقد الزواج (رقم وتاريخ ومكان)" },
      { key: "children", label: "الأطفال (الأسماء والأعمار، أو: بدون أطفال)", type: "textarea", rows: 2 },
      { key: "facts", label: "أسباب الشقاق والوقائع", type: "textarea", rows: 5 },
      { key: "requests", label: "الطلبات (المستحقات، الحضانة، النفقة…)", type: "textarea", rows: 3, placeholder: "مثال: الحكم بالتطليق للشقاق، وبالمستحقات القانونية، ونفقة الأطفال بمبلغ …" },
    ],
    subtitle: (values) => `إلى السيد رئيس قسم قضاء الأسرة بـ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["المدعى عليه(ا)", v(values, "spouse")],
      ["عنوانه(ا)", v(values, "spouseAddress")],
      ["عقد الزواج", v(values, "marriageInfo")],
      ["الأطفال", v(values, "children")],
    ],
    body: (values) => [
      `يتشرف المدعي(ة) بأن يعرض على محكمتكم الموقرة أنه مرتبط بالمدعى عليه(ا) بعقد الزواج ${v(values, "marriageInfo")}، وأن الحياة الزوجية أصبحت مستحيلة بسبب الشقاق المستحكم بينهما:`,
      v(values, "facts"),
      "وحيث إن الشقاق ثابت واستحالت العشرة، فإن المدعي(ة) يلتمس بكل احترام:",
      v(values, "requests"),
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "pension",
    title: "مقال طلب النفقة",
    hint: "نفقة الزوجة والأبناء، لقسم قضاء الأسرة",
    guide:
      "يتقدم لقسم قضاء الأسرة مع عقد الزواج وعقود ازدياد الأطفال وما يثبت دخل الزوج إن أمكن. يمكن طلب نفقة مؤقتة مستعجلة حتى يصدر الحكم.",
    category: "family",
    keywords: "نفقة زوجة أبناء أطفال أسرة مؤقتة",
    courtOnly: true,
    fields: [
      { key: "spouse", label: "الزوج المدعى عليه", auto: "opponent" },
      { key: "spouseAddress", label: "عنوان الزوج" },
      { key: "marriageInfo", label: "عقد الزواج (رقم وتاريخ)" },
      { key: "children", label: "الأطفال (الأسماء وتواريخ الازدياد)", type: "textarea", rows: 2 },
      { key: "amount", label: "النفقة المطلوبة شهريا (بالدرهم)", placeholder: "مثال: 3000" },
      { key: "facts", label: "الوقائع (من إمتى وقف النفقة، دخل الزوج…)", type: "textarea", rows: 4 },
    ],
    subtitle: (values) => `إلى السيد رئيس قسم قضاء الأسرة بـ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["المدعى عليه", v(values, "spouse")],
      ["عنوانه", v(values, "spouseAddress")],
      ["عقد الزواج", v(values, "marriageInfo")],
      ["الأطفال", v(values, "children")],
      ["النفقة المطلوبة", `${v(values, "amount")} درهم شهريا`],
    ],
    body: (values) => [
      "تتشرف المدعية بأن تعرض على محكمتكم الموقرة ما يلي:",
      v(values, "facts"),
      `وحيث إن نفقة الزوجة والأبناء واجبة على الزوج شرعا وقانونا، فإن المدعية تلتمس الحكم على المدعى عليه بأداء نفقة شهرية قدرها ${v(values, "amount")} درهم، تشمل المأكل والملبس والعلاج والسكنى، من تاريخ الامتناع إلى حين سقوطها شرعا، مع النفاذ المعجل وتحميله الصائر.`,
      "كما تلتمس تحديد نفقة مؤقتة مستعجلة إلى حين البت في الدعوى.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "garde",
    title: "طلب الحضانة / تنظيم الزيارة",
    hint: "إسناد الحضانة، إسقاطها، أو تنظيم زيارة الأطفال",
    guide:
      "يتقدم لقسم قضاء الأسرة، والمحكمة كتراعي مصلحة المحضون أولا. أرفق ما يثبت الوضعية (سكنى، عمل، شهادات مدرسية…).",
    category: "family",
    keywords: "حضانة زيارة أطفال إسقاط حضانة محضون",
    courtOnly: true,
    fields: [
      { key: "otherParent", label: "الطرف الآخر (الأب / الأم)", auto: "opponent" },
      { key: "otherAddress", label: "عنوان الطرف الآخر" },
      { key: "kind", label: "نوع الطلب", type: "select", options: ["إسناد الحضانة إلي", "إسقاط الحضانة عن الطرف الآخر وإسنادها إلي", "تنظيم زيارة الأطفال", "توسيع / تعديل أوقات الزيارة"] },
      { key: "children", label: "الأطفال المعنيون (الأسماء والأعمار)", type: "textarea", rows: 2 },
      { key: "facts", label: "الوقائع والأسباب", type: "textarea", rows: 4 },
      { key: "proposal", label: "المقترح (أوقات الزيارة مثلا، اختياري)", type: "textarea", rows: 2, placeholder: "مثال: كل يوم أحد من 10 صباحا إلى 6 مساء، ونصف العطل المدرسية" },
    ],
    subtitle: (values) => `إلى السيد رئيس قسم قضاء الأسرة بـ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الطرف الآخر", v(values, "otherParent")],
      ["عنوانه", v(values, "otherAddress")],
      ["موضوع الطلب", v(values, "kind")],
      ["الأطفال", v(values, "children")],
    ],
    body: (values) => [
      `ألتمس من محكمتكم الموقرة ${v(values, "kind")} بخصوص الأطفال المذكورين أعلاه، وذلك لما يلي:`,
      v(values, "facts"),
      ...(has(values, "proposal") ? ["وأقترح ما يلي:", v(values, "proposal")] : []),
      "وذلك مراعاة لمصلحة المحضونين الفضلى، مع تحميل من يجب الصائر.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "mariage",
    title: "طلب ثبوت الزوجية",
    hint: "إثبات زواج لم يوثق بعقد رسمي",
    guide:
      "يتقدم لقسم قضاء الأسرة مع ما يثبت الزواج والمعاشرة (شهود، أطفال، وثائق مشتركة…). المسطرة عندها شروط وآجال في مدونة الأسرة، والمحامي يراجع الملف.",
    category: "family",
    keywords: "ثبوت زوجية زواج غير موثق فاتحة",
    courtOnly: true,
    fields: [
      { key: "spouse", label: "الزوج(ة) الآخر(ى)", auto: "opponent" },
      { key: "spouseAddress", label: "عنوان الزوج(ة) الآخر(ى)" },
      { key: "since", label: "تاريخ بداية الزواج / المعاشرة", placeholder: "مثال: سنة 2015" },
      { key: "facts", label: "الوقائع والأدلة (شهود، أطفال، وثائق…)", type: "textarea", rows: 5 },
    ],
    subtitle: (values) => `إلى السيد رئيس قسم قضاء الأسرة بـ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الزوج(ة) الآخر(ى)", v(values, "spouse")],
      ["عنوانه(ا)", v(values, "spouseAddress")],
      ["بداية الزواج", v(values, "since")],
    ],
    body: (values) => [
      `ألتمس من محكمتكم الموقرة الحكم بثبوت الزوجية بيني وبين ${v(values, "spouse")} منذ ${v(values, "since")}، وذلك لما يلي:`,
      v(values, "facts"),
      "لذلك، ألتمس الحكم بثبوت هذه الزوجية وأمر ضابط الحالة المدنية بتسجيلها، مع تحميل من يجب الصائر.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "etat-civil",
    title: "طلب وثائق الحالة المدنية",
    hint: "رسم الولادة، عقد ازدياد، رسم الوفاة…",
    guide:
      "يتقدم لمكتب الحالة المدنية بالجماعة أو المقاطعة اللي تسجل فيها الحدث، مع بطاقة التعريف والدفتر العائلي إن وجد. بزاف ديال الوثائق كتطلب حتى عبر البوابة الإلكترونية للحالة المدنية.",
    category: "family",
    keywords: "حالة مدنية رسم ولادة عقد ازدياد وفاة نسخة كاملة",
    fields: [
      { key: "office", label: "مكتب الحالة المدنية بـ", placeholder: "مثال: جماعة الرباط / مقاطعة أكدال" },
      { key: "docWanted", label: "الوثيقة المطلوبة", type: "select", options: ["نسخة كاملة من رسم الولادة", "موجز رسم الولادة (عقد ازدياد)", "نسخة كاملة من رسم الوفاة", "شهادة الوفاة", "نسخة من رسم الزواج"] },
      { key: "personInfo", label: "الشخص المعني (الاسم، تاريخ ومكان الحدث، رقم الرسم إن عرف)", type: "textarea", rows: 2 },
      { key: "copies", label: "عدد النسخ", placeholder: "مثال: نسختان" },
      { key: "purpose", label: "سبب الطلب (اختياري)" },
    ],
    header: (values) => ["المملكة المغربية", "مصلحة الحالة المدنية", v(values, "office")],
    subtitle: (values) => `إلى السيد ضابط الحالة المدنية بـ${v(values, "office")}`,
    meta: (values) => [
      ["الوثيقة المطلوبة", v(values, "docWanted")],
      ["الشخص المعني", v(values, "personInfo")],
      ["عدد النسخ", v(values, "copies")],
    ],
    body: (values) => [
      `ألتمس من سيادتكم تمكيني من ${v(values, "docWanted")} الخاصة بـ${v(values, "personInfo")}، في ${v(values, "copies")}${has(values, "purpose") ? `، وذلك قصد ${v(values, "purpose")}` : ""}.`,
      "وأرفق لكم نسخة من بطاقة التعريف الوطنية، وأنا رهن إشارتكم لأداء الواجبات المستحقة.",
    ],
  }),
  requestTemplate({
    key: "rectif-etat",
    title: "طلب تصحيح رسم الحالة المدنية",
    hint: "غلط في الاسم أو التاريخ في رسم الولادة",
    guide:
      "الأخطاء المادية البسيطة كتصحح عند ضابط الحالة المدنية، والأخطاء الجوهرية خاصها حكم من المحكمة الابتدائية. سول أولا في مكتب الحالة المدنية شنو خاص بالضبط.",
    category: "family",
    keywords: "تصحيح رسم ولادة حالة مدنية خطأ اسم تاريخ",
    fields: [
      { key: "office", label: "مكتب الحالة المدنية / المحكمة", placeholder: "مثال: مكتب الحالة المدنية بجماعة …" },
      { key: "recordInfo", label: "الرسم المعني (نوعه ورقمه وسنته)" },
      { key: "error", label: "الخطأ والصحيح", type: "textarea", rows: 3, placeholder: "مثال: كتب الاسم العائلي «…» والصحيح «…» كما في رسم ولادة الأب" },
      attachmentsField,
    ],
    header: (values) => ["المملكة المغربية", v(values, "office")],
    subtitle: (values) => `إلى السيد ضابط الحالة المدنية / رئيس ${v(values, "office")}`,
    meta: (values) => [["الرسم المعني", v(values, "recordInfo")]],
    body: (values) => [
      `ألتمس من سيادتكم تصحيح الخطأ الوارد في ${v(values, "recordInfo")}، وهو كالتالي:`,
      v(values, "error"),
      ...(has(values, "attachments") ? [`وأرفق لكم ما يثبت ذلك: ${v(values, "attachments")}`] : []),
      "لذلك، ألتمس إجراء التصحيح المطلوب والتأشير به على الرسم، وتمكيني من نسخة مصححة.",
    ],
  }),
  requestTemplate({
    key: "partage",
    title: "مقال طلب قسمة تركة / عقار",
    hint: "قسمة مال على الشياع بين الورثة أو الشركاء",
    guide:
      "يتقدم للمحكمة الابتدائية مع رسم الإراثة وشهادة الملكية. المحكمة كتعين خبيرا لتقويم المال واقتراح القسمة أو البيع بالمزاد إلا تعذرات القسمة العينية. المحامي مهم هنا.",
    category: "family",
    keywords: "قسمة تركة إرث شياع عقار ورثة مزاد",
    courtOnly: true,
    fields: [
      { key: "coowners", label: "الشركاء / الورثة المدعى عليهم", type: "textarea", rows: 3, placeholder: "الأسماء والعناوين…" },
      { key: "property", label: "المال المراد قسمته", type: "textarea", rows: 3, placeholder: "مثال: الدار الكائنة بـ… موضوع الرسم العقاري عدد …" },
      { key: "share", label: "نصيب المدعي(ة)", placeholder: "مثال: الربع / النصف على الشياع" },
      { key: "facts", label: "الوقائع (كيفاش ولا على الشياع، محاولات القسمة بالتراضي…)", type: "textarea", rows: 4 },
    ],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "court")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["المدعى عليهم", v(values, "coowners")],
      ["المال المشاع", v(values, "property")],
      ["نصيب المدعي(ة)", v(values, "share")],
    ],
    body: (values) => [
      "يتشرف المدعي(ة) بأن يعرض على محكمتكم الموقرة ما يلي:",
      v(values, "facts"),
      "وحيث إنه لا يجبر أحد على البقاء في الشياع، فإن المدعي(ة) يلتمس الحكم بقسمة المال المذكور أعلاه، وتعيين خبير لتقويمه واقتراح مشروع القسمة، وعند تعذر القسمة العينية، بيعه بالمزاد العلني وتوزيع الثمن على الشركاء كل حسب نصيبه، مع تحميل من يجب الصائر.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  /* ---------- المقاطعة والإدارات ---------- */
  requestTemplate({
    key: "certificat",
    title: "طلب شهادة إدارية من المقاطعة",
    hint: "عدم العمل، الحياة، العزوبة، التحمل العائلي…",
    guide:
      "يتقدم للملحقة الإدارية التابعة للسكنى مع بطاقة التعريف. الشهادة نفسها كتخرج من الإدارة بعد البحث، وهادا غير الطلب. شهادة السكنى عندها نموذج خاص بها في التطبيق.",
    category: "admin",
    keywords: "شهادة عدم العمل حياة عزوبة تحمل عائلي مقاطعة إدارية",
    fields: [
      { key: "district", label: "الملحقة الإدارية / المقاطعة", placeholder: "مثال: الملحقة الإدارية أكدال" },
      { key: "certWanted", label: "الشهادة المطلوبة", type: "select", options: ["شهادة عدم العمل", "شهادة الحياة", "شهادة العزوبة / عدم الزواج", "شهادة التحمل العائلي", "شهادة عدم الدخل", "شهادة إدارية أخرى"] },
      { key: "details", label: "تفاصيل تهم الشهادة (اختياري)", type: "textarea", rows: 2, placeholder: "مثال: أتحمل مصاريف والدتي وأخوي الصغيرين…" },
      { key: "purpose", label: "سبب الطلب (اختياري)", placeholder: "مثال: ملف اجتماعي / صندوق التقاعد" },
    ],
    header: (values) => ["المملكة المغربية", "وزارة الداخلية", v(values, "district")],
    subtitle: (values) => `إلى السيد قائد ${v(values, "district")}`,
    greeting: "سيدي القائد المحترم،",
    meta: (values) => [["الشهادة المطلوبة", v(values, "certWanted")]],
    body: (values) => [
      `ألتمس من سيادتكم التفضل بتمكيني من ${v(values, "certWanted")}${has(values, "purpose") ? `، وذلك قصد ${v(values, "purpose")}` : ""}.`,
      ...(has(values, "details") ? [v(values, "details")] : []),
      "وأنا رهن إشارتكم لكل بحث أو معاينة ترونها ضرورية، وأرفق نسخة من بطاقة التعريف الوطنية.",
    ],
    closing: ["وتقبلوا، سيدي القائد، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "perte",
    title: "تصريح بضياع وثيقة",
    hint: "بطاقة تعريف، رخصة سياقة، جواز سفر… عند الشرطة/الدرك",
    guide:
      "يودع لدى مصلحة الشرطة أو الدرك الملكي التابعة لمكان الضياع، وكيعطيوك وصل التصريح اللي خاصك لاستخراج وثيقة جديدة. صرح بالحقيقة فقط: الضياع ماشي هو السرقة.",
    category: "admin",
    keywords: "تصريح ضياع بطاقة تعريف جواز رخصة شرطة درك",
    fields: [
      { key: "office", label: "المصلحة (شرطة / درك) بـ", placeholder: "مثال: الدائرة الأمنية … بالرباط" },
      { key: "docLost", label: "الوثيقة الضائعة", type: "select", options: ["بطاقة التعريف الوطنية", "رخصة السياقة", "جواز السفر", "البطاقة الرمادية", "وثيقة أخرى"] },
      { key: "docInfo", label: "رقم الوثيقة ومعلوماتها (إن عرفت)" },
      { key: "circumstances", label: "ظروف الضياع (إمتى وفين)", type: "textarea", rows: 3 },
    ],
    header: (values) => ["المملكة المغربية", v(values, "office")],
    docTitle: "تصريح بضياع",
    subtitle: (values) => `إلى السيد رئيس ${v(values, "office")}`,
    meta: (values) => [
      ["الوثيقة الضائعة", v(values, "docLost")],
      ["معلوماتها", v(values, "docInfo")],
    ],
    body: (values) => [
      `أصرح بأنني أضعت ${v(values, "docLost")} الخاصة بي، ${v(values, "docInfo")}، وذلك في الظروف التالية:`,
      v(values, "circumstances"),
      "وألتمس تسجيل هذا التصريح وتمكيني من وصل به قصد استخراج وثيقة جديدة، وأتحمل كامل المسؤولية عن صحة هذا التصريح.",
    ],
    signatureLabel: "إمضاء المصرح(ة)",
  }),
  requestTemplate({
    key: "changement-adresse",
    title: "تصريح بتغيير محل السكنى",
    hint: "للمقاطعة الجديدة بعد الانتقال",
    guide:
      "يقدم للملحقة الإدارية التابعة للسكنى الجديدة مع ما يثبت السكن (عقد كراء، فاتورة…). كيعاون في شهادة السكنى وتجديد بطاقة التعريف.",
    category: "admin",
    keywords: "تغيير سكنى عنوان انتقال مقاطعة",
    fields: [
      { key: "district", label: "الملحقة الإدارية / المقاطعة الجديدة" },
      { key: "oldAddress", label: "العنوان القديم" },
      { key: "newAddress", label: "العنوان الجديد" },
      { key: "since", label: "تاريخ الانتقال", type: "date" },
    ],
    header: (values) => ["المملكة المغربية", "وزارة الداخلية", v(values, "district")],
    docTitle: "تصريح بتغيير محل السكنى",
    subtitle: (values) => `إلى السيد قائد ${v(values, "district")}`,
    greeting: "سيدي القائد المحترم،",
    meta: (values) => [
      ["العنوان القديم", v(values, "oldAddress")],
      ["العنوان الجديد", v(values, "newAddress")],
      ["تاريخ الانتقال", dateAr(values, "since")],
    ],
    body: (values) => [
      `أصرح بأنني انتقلت من سكناي الكائنة بـ${v(values, "oldAddress")} إلى سكناي الجديدة الكائنة بـ${v(values, "newAddress")}، وذلك بتاريخ ${dateAr(values, "since")}.`,
      "وألتمس تسجيل هذا التغيير لدى مصالحكم، وأرفق ما يثبت السكن الجديد، وأنا رهن إشارتكم لكل بحث أو معاينة.",
    ],
    closing: ["وتقبلوا، سيدي القائد، فائق عبارات التقدير والاحترام."],
    signatureLabel: "إمضاء المصرح(ة)",
  }),
  requestTemplate({
    key: "tadhallom",
    title: "تظلم إداري",
    hint: "الاعتراض على قرار أو تصرف إدارة، قبل المحكمة الإدارية",
    guide:
      "يوجه لرئيس الإدارة المعنية بالبريد المضمون مع الإشعار بالتوصل، واحتفظ بالوصل. التظلم كيوقف آجال الطعن في المحكمة الإدارية في بعض الحالات — سول المحامي على الأجل.",
    category: "admin",
    keywords: "تظلم إداري شكاية إدارة قرار طعن",
    fields: [
      { key: "administration", label: "الإدارة المعنية", placeholder: "مثال: جماعة … / مديرية …" },
      { key: "recipient", label: "إلى السيد(ة)…", placeholder: "مثال: رئيس الجماعة / المدير الجهوي" },
      { key: "decision", label: "القرار / التصرف المتظلم منه", type: "textarea", rows: 3, placeholder: "مثال: قرار رفض رخصة … عدد … بتاريخ …" },
      { key: "grounds", label: "أسباب التظلم", type: "textarea", rows: 4 },
      { key: "demand", label: "المطلوب", placeholder: "مثال: إلغاء القرار المذكور وإعادة دراسة الملف" },
      attachmentsField,
    ],
    header: (values) => ["المملكة المغربية", v(values, "administration")],
    docTitle: "تظلم إداري",
    subtitle: (values) => `إلى السيد(ة) ${v(values, "recipient")}`,
    meta: (values) => [["الموضوع", "تظلم من قرار إداري"]],
    body: (values) => [
      "أتشرف بأن أتقدم إلى سيادتكم بهذا التظلم بخصوص ما يلي:",
      v(values, "decision"),
      "وذلك للأسباب التالية:",
      v(values, "grounds"),
      ...(has(values, "attachments") ? [`وتجدون رفقته: ${v(values, "attachments")}`] : []),
      `لذلك، ألتمس من سيادتكم ${v(values, "demand")}، وإنصافي طبقا للقانون.`,
    ],
  }),
  requestTemplate({
    key: "info",
    title: "طلب الحصول على معلومة / وثيقة إدارية",
    hint: "حق الحصول على المعلومات (قانون 31.13)",
    guide:
      "يوجه للمصلحة اللي عندها المعلومة، مع تحديدها بدقة. الإدارة خاصها تجاوب داخل الأجل القانوني، وإلا يمكن التظلم عند لجنة الحق في الحصول على المعلومات.",
    category: "admin",
    keywords: "معلومات وثيقة إدارية حق الحصول قانون 31.13",
    fields: [
      { key: "administration", label: "الإدارة / المصلحة المعنية" },
      { key: "recipient", label: "إلى السيد(ة)…", placeholder: "مثال: رئيس مصلحة …" },
      { key: "infoWanted", label: "المعلومة / الوثيقة المطلوبة بالضبط", type: "textarea", rows: 3 },
      { key: "purpose", label: "سبب الطلب (اختياري)" },
    ],
    header: (values) => ["المملكة المغربية", v(values, "administration")],
    subtitle: (values) => `إلى السيد(ة) ${v(values, "recipient")}`,
    meta: (values) => [["الموضوع", "طلب الحصول على معلومة"]],
    body: (values) => [
      "طبقا لمقتضيات القانون رقم 31.13 المتعلق بالحق في الحصول على المعلومات، ألتمس من سيادتكم تمكيني من المعلومة / الوثيقة التالية:",
      v(values, "infoWanted"),
      ...(has(values, "purpose") ? [`وذلك قصد ${v(values, "purpose")}.`] : []),
      "وأنا مستعد لأداء مصاريف النسخ إن وجدت، وألتمس التوصل بالجواب داخل الأجل القانوني.",
    ],
  }),
  requestTemplate({
    key: "audience-admin",
    title: "طلب مقابلة مسؤول",
    hint: "مقابلة قائد، رئيس جماعة، مدير مصلحة…",
    guide: "طلب قصير ومهذب: حدد الموضوع باختصار وخلي رقم الهاتف واضح باش يعيطو ليك للموعد.",
    category: "admin",
    keywords: "مقابلة مسؤول قائد رئيس جماعة موعد",
    fields: [
      { key: "administration", label: "الإدارة / المصلحة" },
      { key: "recipient", label: "المسؤول المطلوب مقابلته", placeholder: "مثال: قائد الملحقة الإدارية …" },
      { key: "subject", label: "موضوع المقابلة باختصار", type: "textarea", rows: 3 },
    ],
    header: (values) => ["المملكة المغربية", v(values, "administration")],
    docTitle: "طلب مقابلة",
    subtitle: (values) => `إلى السيد(ة) ${v(values, "recipient")}`,
    meta: (values) => [["الموضوع", "طلب مقابلة"]],
    body: (values) => [
      "ألتمس من سيادتكم التفضل باستقبالي قصد مناقشة الموضوع التالي:",
      v(values, "subject"),
      "وأنا رهن إشارتكم في الوقت الذي يناسبكم، ويمكن الاتصال بي على رقم الهاتف المذكور أعلاه لتحديد الموعد.",
    ],
  }),
  requestTemplate({
    key: "titre-foncier",
    title: "طلب شهادة الملكية / نسخة الرسم العقاري",
    hint: "من المحافظة العقارية",
    guide:
      "يتقدم للمحافظة العقارية التابع لها العقار مع رقم الرسم العقاري وبطاقة التعريف وأداء الواجبات. شهادة الملكية كتبين المالك والتحملات (حجز، رهن…).",
    category: "admin",
    keywords: "شهادة ملكية رسم عقاري محافظة عقار تحفيظ",
    fields: [
      { key: "office", label: "المحافظة العقارية بـ", placeholder: "مثال: المحافظة العقارية بالرباط" },
      { key: "docWanted", label: "المطلوب", type: "select", options: ["شهادة الملكية", "نسخة من الرسم العقاري", "شهادة بعدم التقييد / التحملات"] },
      { key: "titleInfo", label: "رقم الرسم العقاري وموقع العقار", placeholder: "مثال: الرسم العقاري عدد 12345/61، الكائن بـ…" },
      { key: "purpose", label: "سبب الطلب (اختياري)", placeholder: "مثال: ملف بيع / قسمة / قرض" },
    ],
    header: (values) => ["المملكة المغربية", "الوكالة الوطنية للمحافظة العقارية", v(values, "office")],
    subtitle: (values) => `إلى السيد المحافظ على الأملاك العقارية بـ${v(values, "office")}`,
    greeting: "سيدي المحافظ المحترم،",
    meta: (values) => [
      ["المطلوب", v(values, "docWanted")],
      ["العقار المعني", v(values, "titleInfo")],
    ],
    body: (values) => [
      `ألتمس من سيادتكم تمكيني من ${v(values, "docWanted")} المتعلقة بـ${v(values, "titleInfo")}${has(values, "purpose") ? `، وذلك قصد ${v(values, "purpose")}` : ""}.`,
      "وأنا رهن إشارتكم لأداء الواجبات المستحقة وتقديم كل وثيقة لازمة.",
    ],
    closing: ["وتقبلوا، سيدي المحافظ، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "permis-construire",
    title: "طلب رخصة بناء / إصلاح",
    hint: "من الجماعة، قبل بداية الأشغال",
    guide:
      "يتقدم للجماعة التابع لها العقار مع تصميم ووثائق الملكية، ورخصة الإصلاح البسيط أخف من رخصة البناء. ما تبداش الأشغال قبل ما تخرج الرخصة.",
    category: "admin",
    keywords: "رخصة بناء إصلاح جماعة أشغال ترميم",
    fields: [
      { key: "commune", label: "الجماعة", placeholder: "مثال: جماعة الرباط / جماعة تمارة" },
      { key: "kind", label: "نوع الرخصة", type: "select", options: ["رخصة إصلاح", "رخصة بناء", "رخصة ترميم / تدعيم"] },
      { key: "property", label: "العقار المعني (العنوان ورقم الرسم إن وجد)", type: "textarea", rows: 2 },
      { key: "works", label: "الأشغال المراد إنجازها", type: "textarea", rows: 3 },
      attachmentsField,
    ],
    header: (values) => ["المملكة المغربية", v(values, "commune")],
    subtitle: (values) => `إلى السيد رئيس ${v(values, "commune")}`,
    greeting: "سيدي الرئيس المحترم،",
    meta: (values) => [
      ["الرخصة المطلوبة", v(values, "kind")],
      ["العقار المعني", v(values, "property")],
    ],
    body: (values) => [
      `ألتمس من سيادتكم منحي ${v(values, "kind")} بخصوص العقار المذكور أعلاه، قصد إنجاز الأشغال التالية:`,
      v(values, "works"),
      ...(has(values, "attachments") ? [`وتجدون رفقته: ${v(values, "attachments")}`] : []),
      "وأتعهد باحترام التصميم المرخص وقوانين التعمير الجاري بها العمل، وأنا رهن إشارتكم لأداء الواجبات المستحقة.",
    ],
    closing: ["وتقبلوا، سيدي الرئيس، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "attestation-travail",
    title: "طلب شهادة عمل / أجرة",
    hint: "من المشغل، لملف قرض أو إدارة",
    guide: "يوجه للمشغل أو مصلحة الموارد البشرية. شهادة العمل حق للعامل، وشهادة الأجرة كتبين الراتب الشهري.",
    category: "admin",
    keywords: "شهادة عمل أجرة مشغل راتب وظيفة",
    fields: [
      { key: "employer", label: "المشغل / الشركة" },
      { key: "job", label: "المنصب / المهمة" },
      { key: "since", label: "تاريخ بداية العمل", type: "date" },
      { key: "docWanted", label: "الشهادة المطلوبة", type: "select", options: ["شهادة العمل", "شهادة الأجرة", "شهادة العمل والأجرة معا"] },
      { key: "purpose", label: "سبب الطلب (اختياري)", placeholder: "مثال: ملف قرض سكني" },
    ],
    header: () => ["المملكة المغربية"],
    subtitle: (values) => `إلى السيد مدير ${v(values, "employer")}`,
    meta: (values) => [
      ["المنصب", v(values, "job")],
      ["تاريخ بداية العمل", dateAr(values, "since")],
      ["الشهادة المطلوبة", v(values, "docWanted")],
    ],
    body: (values) => [
      `ألتمس من سيادتكم تمكيني من ${v(values, "docWanted")} الخاصة بي، حيث إنني أشتغل لديكم بصفة ${v(values, "job")} منذ ${dateAr(values, "since")}${has(values, "purpose") ? `، وذلك قصد ${v(values, "purpose")}` : ""}.`,
      "وأشكركم على حسن تعاونكم.",
    ],
  }),
  requestTemplate({
    key: "certificat-scolaire",
    title: "طلب شهادة مدرسية",
    hint: "من المؤسسة التعليمية، للتلميذ أو الطالب",
    guide: "يوجه لمدير المؤسسة مع اسم التلميذ والقسم والسنة الدراسية. شهادة التمدرس كتطلب بزاف للملفات الاجتماعية والمنح.",
    category: "admin",
    keywords: "شهادة مدرسية تمدرس تلميذ طالب مدرسة",
    fields: [
      { key: "school", label: "المؤسسة التعليمية" },
      { key: "student", label: "اسم التلميذ(ة) / الطالب(ة) الكامل" },
      { key: "classInfo", label: "القسم / المستوى والسنة الدراسية", placeholder: "مثال: السنة الثانية بكالوريا، 2025/2026" },
      { key: "purpose", label: "سبب الطلب (اختياري)" },
    ],
    header: () => ["المملكة المغربية", "وزارة التربية الوطنية"],
    subtitle: (values) => `إلى السيد مدير ${v(values, "school")}`,
    greeting: "سيدي المدير المحترم،",
    meta: (values) => [
      ["التلميذ(ة)", v(values, "student")],
      ["القسم / المستوى", v(values, "classInfo")],
    ],
    body: (values) => [
      `ألتمس من سيادتكم تمكيني من شهادة مدرسية تثبت تمدرس ${v(values, "student")} بمؤسستكم في ${v(values, "classInfo")}${has(values, "purpose") ? `، وذلك قصد ${v(values, "purpose")}` : ""}.`,
      "وأشكركم على حسن تعاونكم.",
    ],
    closing: ["وتقبلوا، سيدي المدير، فائق عبارات التقدير والاحترام."],
  }),
  requestTemplate({
    key: "demission",
    title: "استقالة من العمل",
    hint: "بصيغة رسمية، مع احترام أجل الإخطار",
    guide:
      "تسلم للمشغل مقابل وصل أو بالبريد المضمون، واحترم أجل الإخطار المكتوب في عقد العمل. طلب شهادة العمل ووصل تصفية الحساب عند المغادرة.",
    category: "admin",
    keywords: "استقالة عمل مشغل مغادرة إخطار",
    fields: [
      { key: "employer", label: "المشغل / الشركة" },
      { key: "job", label: "المنصب" },
      { key: "lastDay", label: "آخر يوم عمل مقترح", type: "date" },
      { key: "reason", label: "سبب الاستقالة (اختياري)", placeholder: "مثال: أسباب شخصية" },
    ],
    header: () => ["المملكة المغربية"],
    docTitle: "استقالة",
    subtitle: (values) => `إلى السيد مدير ${v(values, "employer")}`,
    meta: (values) => [
      ["المنصب", v(values, "job")],
      ["آخر يوم عمل", dateAr(values, "lastDay")],
    ],
    body: (values) => [
      `أتشرف بأن أخبركم بقراري الاستقالة من منصبي بصفة ${v(values, "job")} لدى مؤسستكم${has(values, "reason") ? `، وذلك بسبب ${v(values, "reason")}` : ""}.`,
      `وأقترح أن يكون آخر يوم عمل لي هو ${dateAr(values, "lastDay")}، احتراما لأجل الإخطار، وأنا مستعد لتسليم مهامي لمن تعينونه.`,
      "وألتمس تمكيني عند المغادرة من شهادة العمل وكل الوثائق المتعلقة بتصفية حسابي، وأشكركم على الفترة التي قضيتها لديكم.",
    ],
  }),
  requestTemplate({
    key: "conge",
    title: "طلب عطلة / رخصة غياب",
    hint: "من المشغل أو الإدارة",
    guide: "حدد تاريخ البداية والنهاية وسبب الغياب إلا كان استثنائيا، وخلي الطلب قبل الموعد بوقت كافٍ.",
    category: "admin",
    keywords: "عطلة رخصة غياب إجازة مشغل",
    fields: [
      { key: "employer", label: "المشغل / الإدارة" },
      { key: "job", label: "المنصب (اختياري)" },
      { key: "from", label: "من تاريخ", type: "date" },
      { key: "to", label: "إلى تاريخ", type: "date" },
      { key: "kind", label: "نوع العطلة", type: "select", options: ["عطلة سنوية", "رخصة غياب استثنائية", "رخصة مرضية (بشهادة طبية)"] },
      { key: "reason", label: "السبب (اختياري)" },
    ],
    header: () => ["المملكة المغربية"],
    subtitle: (values) => `إلى السيد مدير ${v(values, "employer")}`,
    meta: (values) => [
      ...(has(values, "job") ? [["المنصب", v(values, "job")] as [string, string]] : []),
      ["نوع العطلة", v(values, "kind")],
      ["المدة", `من ${dateAr(values, "from")} إلى ${dateAr(values, "to")}`],
    ],
    body: (values) => [
      `ألتمس من سيادتكم منحي ${v(values, "kind")} من ${dateAr(values, "from")} إلى ${dateAr(values, "to")}${has(values, "reason") ? `، وذلك بسبب ${v(values, "reason")}` : ""}.`,
      "وأتعهد باستئناف عملي مباشرة بعد انتهاء هذه العطلة، وباتخاذ كل الترتيبات اللازمة لضمان استمرارية العمل أثناء غيابي.",
    ],
  }),
  /* ---------- عقود والتزامات بين الناس ---------- */
  partyTemplate({
    key: "reconnaissance",
    title: "اعتراف بدين",
    hint: "إثبات دين بين شخصين، مع مصادقة الإمضاء",
    guide:
      "يوقع المدين ويصادق على الإمضاء في المقاطعة. كتب المبلغ بالأرقام والحروف وأجل الأداء، واحتفظ بالأصل — هو السند اللي كيتبنى عليه طلب الأداء إلا ما خلصش.",
    keywords: "اعتراف دين قرض سلف أداء مصادقة",
    firstLabel: "المدين",
    secondLabel: "الدائن",
    stamp: true,
    fields: [
      { key: "amount", label: "مبلغ الدين (بالأرقام، درهم)", placeholder: "مثال: 15000" },
      { key: "amountWords", label: "المبلغ بالحروف", placeholder: "مثال: خمسة عشر ألف درهم" },
      { key: "cause", label: "سبب الدين", placeholder: "مثال: قرض تسلمه نقدا / ثمن سلعة" },
      { key: "dueDate", label: "تاريخ الأداء", type: "date" },
      { key: "installments", label: "الأداء بالتقسيط (اختياري)", placeholder: "مثال: 1500 درهم كل شهر ابتداء من …" },
    ],
    body: (values) => [
      `أنا الموقع أسفله، السيد(ة) ${v(values, "fullName")}، الحامل(ة) لبطاقة التعريف الوطنية رقم ${v(values, "cin")}، أعترف بأنني مدين للسيد(ة) ${v(values, "party2Name")}، الحامل(ة) لبطاقة التعريف الوطنية رقم ${v(values, "party2Cin")}، بمبلغ ${v(values, "amount")} درهم (${v(values, "amountWords")})، وهو ${v(values, "cause")}.`,
      `وألتزم بأداء هذا المبلغ كاملا في أجل أقصاه ${dateAr(values, "dueDate")}${has(values, "installments") ? `، على الشكل التالي: ${v(values, "installments")}` : ""}.`,
      "وفي حالة عدم الأداء في الأجل، يحق للدائن المطالبة بالمبلغ كاملا دفعة واحدة أمام المحكمة المختصة، مع تحميلي الصائر.",
      "حرر هذا الاعتراف في نظيرين، سلم أحدهما للدائن.",
    ],
  }),
  partyTemplate({
    key: "recu",
    title: "وصل أداء / توصيل باستلام مبلغ",
    hint: "إثبات أن مبلغا تسلم، كراء أو دين أو عربون",
    guide:
      "يوقع المستلم ويحتفظ المؤدي بالأصل. حدد سبب الأداء والفترة إلا كان كراء، باش ما يتعاودش الطلب بنفس المبلغ.",
    keywords: "وصل أداء توصيل استلام مبلغ عربون كراء",
    firstLabel: "المستلم",
    secondLabel: "المؤدي",
    fields: [
      { key: "amount", label: "المبلغ المستلم (بالأرقام، درهم)" },
      { key: "amountWords", label: "المبلغ بالحروف" },
      { key: "cause", label: "سبب الأداء", placeholder: "مثال: واجب كراء شهر يناير 2026 للشقة الكائنة بـ…" },
      { key: "method", label: "طريقة الأداء", type: "select", options: ["نقدا", "شيك", "تحويل بنكي", "أداء إلكتروني"] },
    ],
    body: (values) => [
      `أنا الموقع أسفله، السيد(ة) ${v(values, "fullName")}، الحامل(ة) لبطاقة التعريف الوطنية رقم ${v(values, "cin")}، أشهد بأنني تسلمت من السيد(ة) ${v(values, "party2Name")} مبلغ ${v(values, "amount")} درهم (${v(values, "amountWords")})، ${v(values, "method")}، وذلك مقابل:`,
      v(values, "cause"),
      "وبهذا أبرئ ذمة المؤدي من المبلغ المذكور أعلاه، وسلم له هذا الوصل للإدلاء به عند الحاجة.",
    ],
  }),
  partyTemplate({
    key: "bail",
    title: "عقد كراء سكني",
    hint: "عقد كراء محل للسكنى بين المكري والمكتري",
    guide:
      "يحرر في نظيرين ويصادق على الإمضاءات في المقاطعة، والمكري خاصو يصرح بالكراء لدى الإدارة. حدد الوجيبة والأجل والضمانة والزيادات بوضوح باش ما يكونش نزاع.",
    keywords: "عقد كراء سكني مكري مكتري وجيبة ضمانة",
    firstLabel: "المكري",
    secondLabel: "المكتري",
    stamp: true,
    fields: [
      { key: "property", label: "المحل المكترى (العنوان والوصف)", type: "textarea", rows: 2, placeholder: "مثال: شقة بالطابق الثاني، عمارة …، شارع …، تتكون من غرفتين وصالة ومطبخ وحمام" },
      { key: "rent", label: "الوجيبة الكرائية الشهرية (درهم)" },
      { key: "deposit", label: "مبلغ الضمانة (درهم، اختياري)" },
      { key: "startDate", label: "تاريخ بداية الكراء", type: "date" },
      { key: "duration", label: "مدة العقد", placeholder: "مثال: سنة قابلة للتجديد" },
      { key: "charges", label: "الماء والكهرباء والمصاريف (اختياري)", placeholder: "مثال: على عاتق المكتري" },
    ],
    body: (values) => [
      `بموجب هذا العقد، أكرى السيد(ة) ${v(values, "fullName")} للسيد(ة) ${v(values, "party2Name")} المحل التالي: ${v(values, "property")}، قصد السكنى فقط.`,
      `المادة 1: مدة الكراء ${v(values, "duration")}، ابتداء من ${dateAr(values, "startDate")}، قابلة للتجديد باتفاق الطرفين.`,
      `المادة 2: الوجيبة الكرائية محددة في ${v(values, "rent")} درهم شهريا، تؤدى في بداية كل شهر مقابل وصل${has(values, "deposit") ? `، وقد سلم المكتري مبلغ ${v(values, "deposit")} درهم كضمانة تسترجع عند إخلاء المحل بعد خصم ما قد يكون مستحقا` : ""}.`,
      `المادة 3: يلتزم المكتري بالمحافظة على المحل واستعماله للسكنى فقط، وعدم إدخال أي تغيير عليه أو كرائه من الباطن دون إذن كتابي من المكري${has(values, "charges") ? `، ومصاريف الماء والكهرباء ${v(values, "charges")}` : ""}.`,
      "المادة 4: عند انتهاء العقد أو فسخه، يلتزم المكتري بإخلاء المحل وتسليم المفاتيح في الحالة التي تسلمه بها، مع مراعاة الاستعمال العادي.",
      "حرر هذا العقد في نظيرين أصليين، تسلم كل طرف نظيرا منه.",
    ],
  }),
  partyTemplate({
    key: "resiliation",
    title: "فسخ عقد كراء بالتراضي وتسليم محل",
    hint: "إنهاء الكراء باتفاق الطرفين واسترجاع الضمانة",
    guide:
      "يوقع الطرفان عند تسليم المفاتيح، ويدون حالة المحل وقراءات عدادات الماء والكهرباء، وشنو ترجع من الضمانة وشنو تقطع منها.",
    keywords: "فسخ كراء إخلاء تسليم مفاتيح ضمانة تراضي",
    firstLabel: "المكري",
    secondLabel: "المكتري",
    fields: [
      { key: "property", label: "المحل المعني (العنوان)" },
      { key: "contractInfo", label: "عقد الكراء (تاريخه إن وجد، اختياري)" },
      { key: "state", label: "حالة المحل عند التسليم وقراءات العدادات", type: "textarea", rows: 3 },
      { key: "depositBack", label: "الضمانة (شنو ترجع وشنو تقطع)", type: "textarea", rows: 2 },
    ],
    body: (values) => [
      `اتفق الطرفان على فسخ عقد كراء المحل الكائن بـ${v(values, "property")}${has(values, "contractInfo") ? `، المبرم بتاريخ ${v(values, "contractInfo")}` : ""}، بالتراضي بينهما ابتداء من تاريخ هذا المحضر.`,
      `وقد سلم المكتري مفاتيح المحل إلى المكري، ووجد المحل في الحالة التالية: ${v(values, "state")}`,
      `وبخصوص الضمانة: ${v(values, "depositBack")}`,
      "وبهذا يبرئ كل طرف ذمة الآخر من كل ما يتعلق بعقد الكراء المذكور، ولا يبقى لأي منهما حق مطالبة الآخر بشيء بسببه.",
    ],
  }),
  partyTemplate({
    key: "accord",
    title: "اتفاق صلح بين طرفين",
    hint: "إنهاء نزاع بالتراضي، مع مصادقة الإمضاء",
    guide:
      "كتب بنود الصلح بدقة: شنو غادي يدير كل طرف، والمبالغ والآجال. الصلح المصادق على إمضائه كيقوي الحجة، ويمكن الإشهاد به أمام المحكمة إلا كان ملف جارٍ.",
    keywords: "صلح اتفاق نزاع تراضي تسوية",
    firstLabel: "الطرف الأول",
    secondLabel: "الطرف الثاني",
    stamp: true,
    fields: [
      { key: "dispute", label: "موضوع النزاع", type: "textarea", rows: 3 },
      { key: "terms", label: "بنود الصلح (شنو التزم به كل طرف، المبالغ والآجال)", type: "textarea", rows: 5 },
    ],
    body: (values) => [
      "اتفق الطرفان الموقعان أسفله على إنهاء النزاع القائم بينهما بالصلح والتراضي، وهو:",
      v(values, "dispute"),
      "وذلك وفق البنود التالية:",
      v(values, "terms"),
      "ويتنازل كل طرف عن كل دعوى أو مطالبة تتعلق بموضوع هذا النزاع، ويلتزم بتنفيذ بنود هذا الاتفاق بحسن نية، وفي حالة الإخلال يحق للطرف المتضرر اللجوء إلى المحكمة المختصة.",
      "حرر هذا الاتفاق في نظيرين، تسلم كل طرف نظيرا منه.",
    ],
  }),
  partyTemplate({
    key: "vente-meuble",
    title: "عقد بيع منقول",
    hint: "بيع سيارة، دراجة، أثاث، آلة… بين شخصين",
    guide:
      "بالنسبة للسيارات والدراجات المسجلة، البيع الرسمي كيكون باستمارة مصلحة تسجيل السيارات — هاد العقد غير مكمل. حدد الشيء المبيع برقمه التسلسلي إلا كان، والثمن وطريقة الأداء.",
    keywords: "بيع سيارة دراجة منقول أثاث عقد بيع",
    firstLabel: "البائع",
    secondLabel: "المشتري",
    stamp: true,
    fields: [
      { key: "item", label: "الشيء المبيع (الوصف والرقم التسلسلي إن وجد)", type: "textarea", rows: 2, placeholder: "مثال: سيارة من نوع …، رقم التسجيل …، رقم الهيكل …" },
      { key: "price", label: "ثمن البيع (بالأرقام، درهم)" },
      { key: "priceWords", label: "الثمن بالحروف" },
      { key: "payment", label: "طريقة الأداء", placeholder: "مثال: نقدا عند التوقيع / شيك رقم …" },
      { key: "state", label: "حالة الشيء المبيع (اختياري)", placeholder: "مثال: بيع على حالته بعد معاينة المشتري له" },
    ],
    body: (values) => [
      `باع السيد(ة) ${v(values, "fullName")} إلى السيد(ة) ${v(values, "party2Name")} ما يلي: ${v(values, "item")}.`,
      `وذلك بثمن قدره ${v(values, "price")} درهم (${v(values, "priceWords")})، أدي ${v(values, "payment")}، ويشهد البائع بتسلمه كاملا.`,
      ...(has(values, "state") ? [`وقد تم البيع ${v(values, "state")}.`] : []),
      "وتسلم المشتري الشيء المبيع ووثائقه، وأصبح مالكا له من تاريخ هذا العقد، ويتحمل من هذا التاريخ كل ما يتعلق به من مصاريف ومسؤوليات.",
      "حرر هذا العقد في نظيرين، تسلم كل طرف نظيرا منه.",
    ],
  }),
];

export function templateByKey(key: string): DocTemplate | undefined {
  return TEMPLATES.find((t) => t.key === key);
}

/* ---------- export: self-contained print sheet (HTML file) ---------- */
/** تنبيه المراجعة: في أسفل كل وثيقة كتخرج للطبع/PDF، صغير وواضح. */
export const PRINT_FOOTER =
  "هاد الوثيقة تعمرات من المعلومات المدخلة، والمراجعة النهائية قبل الطبع أو الإرسال مسؤولية الأستاذ.";
export const printFooterHtml = `<footer class="dalil-print-footer">${PRINT_FOOTER}</footer>`;
export const PRINT_FOOTER_CSS = `
  .dalil-print-footer { margin-top: 10mm; padding-top: 3mm; border-top: 1px solid #999;
    text-align: center; font-size: 10px; line-height: 1.6; color: #444;
    font-family: "Segoe UI", Tahoma, sans-serif; }
  @media print {
    .dalil-print-footer { position: fixed; bottom: 0; left: 0; right: 0;
      margin: 0; background: #fff; font-size: 8.5pt; }
  }`;
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function parasHtml(paragraphs: string[]): string {
  return paragraphs
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/* True A4 sheet. On screen the page keeps its 210x297mm proportions at any
   width (all sizes in cqw: 1cqw = 2.1mm), so it never looks stretched on a
   phone. In print, @page supplies the margins and pt sizes take over, so
   the printed page matches the preview exactly. */
const PRINT_CSS = `
  @page { size: A4 portrait; margin: 17mm; }
  * { box-sizing: border-box; }
  body { font-family: "Traditional Arabic", "Amiri", "Noto Naskh Arabic", "Times New Roman", serif;
    direction: rtl; color: #171717; margin: 0; background: #d4d4d4; }
  .toolbar { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap;
    align-items: center; justify-content: space-between; gap: 10px;
    background: #16283f; color: #fff; padding: 12px 16px;
    font-family: "Segoe UI", Tahoma, sans-serif; }
  .toolbar p { margin: 0; font-size: 16px; font-weight: 600; text-align: right; }
  .toolbar button { font: inherit; font-size: 17px; font-weight: 700; cursor: pointer;
    background: #fff; color: #16283f; border: 0; border-radius: 999px; padding: 10px 22px; }
  .page-wrap { container-type: inline-size; width: min(210mm, 100%); margin: 14px auto; }
  .sheet { background: #fff; box-shadow: 0 4px 24px rgba(0,0,0,.35);
    min-height: 141.4cqw; padding: 8.1cqw; font-size: 2.35cqw; line-height: 1.95;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .header { text-align: center; font-weight: bold; line-height: 1.7; font-size: 2.3cqw; }
  .header .kingdom { font-size: 2.7cqw; }
  .header .rule { border-top: 0.45cqw double #171717; width: 26cqw; margin: 1.2cqw auto 0; }
  h1 { text-align: center; font-size: 3.5cqw; line-height: 1.5; margin: 3.6cqw 0 0;
    text-decoration: underline; text-decoration-thickness: 0.18cqw; text-underline-offset: 1.1cqw; }
  .subtitle { text-align: center; font-weight: bold; font-size: 2.6cqw; line-height: 1.7; margin: 1.6cqw 0 0; }
  table.meta { width: 100%; border-collapse: collapse; margin: 3.4cqw 0 0; font-size: 2.2cqw; line-height: 1.7; }
  table.meta tr { break-inside: avoid; }
  table.meta td { border: 1px solid #404040; padding: 1cqw 1.6cqw; vertical-align: top; }
  table.meta td.label { width: 33%; font-weight: bold; background: #f5f5f5; }
  .body { margin-top: 3.4cqw; }
  .body p { margin: 0 0 1.4cqw; text-align: justify; }
  .place-date { margin-top: 3.8cqw; text-align: left; font-weight: bold; }
  .sign-row { display: flex; justify-content: space-between; gap: 4cqw; margin-top: 2.4cqw; break-inside: avoid; }
  .sign-box { width: 46%; min-height: 17cqw; border: 1px solid #404040; padding: 1.6cqw;
    text-align: center; font-weight: bold; font-size: 2.1cqw; line-height: 1.7; white-space: pre-line; }
  .sign-plain { width: 46%; text-align: center; font-weight: bold; white-space: pre-line; }
  @media print {
    body { background: #fff; }
    .toolbar { display: none; }
    .page-wrap { width: auto; margin: 0; }
    .sheet { box-shadow: none; min-height: auto; padding: 0; font-size: 14pt; line-height: 1.95; }
    .header { font-size: 14pt; }
    .header .kingdom { font-size: 16pt; }
    .header .rule { border-top: 3pt double #171717; width: 55mm; margin-top: 3mm; }
    h1 { font-size: 21pt; margin-top: 8mm; text-underline-offset: 2.5mm; }
    .subtitle { font-size: 15.5pt; margin-top: 3.5mm; }
    table.meta { margin-top: 7mm; font-size: 13pt; }
    table.meta td { padding: 2mm 3.5mm; }
    .body { margin-top: 7mm; }
    .body p { margin-bottom: 3mm; }
    .place-date { margin-top: 8mm; }
    .sign-row { gap: 8mm; margin-top: 5mm; }
    .sign-box { min-height: 36mm; padding: 3.5mm; font-size: 12.5pt; }
  }
${PRINT_FOOTER_CSS}
`;

export function sheetToPrintHtml(sheet: SheetData, docTitle: string): string {
  const meta = sheet.meta
    .map(([label, value]) => `<tr><td class="label">${esc(label)}</td><td>${esc(value)}</td></tr>`)
    .join("\n");
  const stamp = sheet.stampLabel
    ? `<div class="sign-box">${esc(sheet.stampLabel)}</div>`
    : `<div class="sign-plain"></div>`;
  const header = sheet.header
    .map((h, i) => (i === 0 ? `<div class="kingdom">${esc(h)}</div>` : `<div>${esc(h)}</div>`))
    .join("");
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(docTitle)}</title><style>${PRINT_CSS}</style></head>
<body>
<div class="toolbar"><p>ورقة A4 واجدة للطبع — في إعدادات الطباعة اختار A4 وخلي الحجم 100%</p><button type="button" onclick="window.print()">اطبع الورقة</button></div>
<div class="page-wrap"><div class="sheet">
<div class="header">${header}<div class="rule"></div></div>
<h1>${esc(sheet.title)}</h1>
${sheet.subtitle ? `<div class="subtitle">${esc(sheet.subtitle)}</div>` : ""}
<table class="meta">${meta}</table>
<div class="body">
${parasHtml(sheet.paragraphs)}
${parasHtml(sheet.closing)}
</div>
<div class="place-date">${esc(sheet.placeDate)}</div>
<div class="sign-row"><div class="sign-plain">${esc(sheet.signatureLabel)}</div>${stamp}</div>
${printFooterHtml}
</div></div></body></html>`;
}

export function sheetToText(sheet: SheetData): string {
  const lines: string[] = [
    ...sheet.header,
    "",
    sheet.title,
    ...(sheet.subtitle ? [sheet.subtitle] : []),
    "",
    ...sheet.meta.map(([label, value]) => `${label}: ${value}`),
    "",
    ...sheet.paragraphs,
    ...sheet.closing,
    "",
    sheet.placeDate,
    sheet.signatureLabel,
  ];
  return lines.join("\n");
}

/** One tidy print file with every photographed page of a client/case. */
export function imagesToPrintHtml(
  title: string,
  subtitle: string,
  items: { title: string; dataUrl: string }[],
): string {
  const pages = items
    .map(
      (item) => `<section class="page"><h2>${esc(item.title)}</h2>
<img src="${item.dataUrl}" alt="${esc(item.title)}"></section>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: "Traditional Arabic", "Amiri", "Noto Naskh Arabic", serif;
    direction: rtl; color: #171717; margin: 0; background: #d4d4d4; }
  .toolbar { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap;
    align-items: center; justify-content: space-between; gap: 10px;
    background: #16283f; color: #fff; padding: 12px 16px;
    font-family: "Segoe UI", Tahoma, sans-serif; }
  .toolbar p { margin: 0; font-size: 16px; font-weight: 600; }
  .toolbar button { font: inherit; font-size: 17px; font-weight: 700; cursor: pointer;
    background: #fff; color: #16283f; border: 0; border-radius: 999px; padding: 10px 22px; }
  .page-wrap { container-type: inline-size; width: min(210mm, 100%); margin: 14px auto; }
  .page { background: #fff; box-shadow: 0 4px 24px rgba(0,0,0,.35);
    min-height: 141.4cqw; padding: 6.7cqw; margin-bottom: 14px; text-align: center;
    display: flex; flex-direction: column; }
  .cover { align-items: center; justify-content: center; }
  .cover h1 { font-size: 4.2cqw; margin: 0 0 2cqw; }
  .cover p { font-size: 2.8cqw; margin: 0; color: #333; }
  .page h2 { font-size: 2.9cqw; margin: 0 0 3cqw; }
  .page img { width: 100%; flex: 1; min-height: 0; object-fit: contain; border: 1px solid #bbb; }
  @media print {
    body { background: #fff; }
    .toolbar { display: none; }
    .page-wrap { width: auto; margin: 0; }
    .page { box-shadow: none; padding: 0; margin: 0; height: 272mm;
      page-break-inside: avoid; page-break-after: always; }
    .page:last-child { page-break-after: auto; }
    .cover h1 { font-size: 26pt; }
    .cover p { font-size: 17pt; }
    .page h2 { font-size: 17pt; margin-bottom: 5mm; }
  }
${PRINT_FOOTER_CSS}
</style></head><body>
<div class="toolbar"><p>أوراق A4 واجدة للطبع — في إعدادات الطباعة اختار A4 وخلي الحجم 100%</p><button type="button" onclick="window.print()">اطبع الأوراق</button></div>
<div class="page-wrap">
<section class="page cover"><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></section>
${pages}
</div>
${printFooterHtml}
</body></html>`;
}
