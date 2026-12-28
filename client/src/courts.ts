/* Every court in Morocco, ready to pick — nobody types a court name by
   hand. Seats follow the judicial map decree 2.23.665 (10 Nov 2023,
   BO 7260) as updated to 16 Mar 2026: 89 first-instance courts (incl.
   Casablanca's civil/social/penal three), 10 commercial and 10
   administrative first-instance courts, 24 courts of appeal, 5
   commercial and 5 administrative courts of appeal, and the Court of
   Cassation in Rabat. Family sections sit inside each first-instance
   court, so they are listed too. */

/** بـ + city, written the official way: بالرباط، بأكادير، بفاس. */
function at(city: string): string {
  if (city.startsWith("ابن")) return `با${city.slice(1)}`;
  if (city.startsWith("ال") || /^[أإآ]/.test(city)) return `ب${city}`;
  return `بـ${city}`;
}

export type CourtKind =
  | "first"
  | "appeal"
  | "commercial"
  | "administrative"
  | "family"
  | "cassation";

export interface CourtGroup {
  key: CourtKind;
  /** Full heading, e.g. «المحاكم الابتدائية». */
  label: string;
  /** Short tab label, e.g. «الابتدائية». */
  shortLabel: string;
  courts: string[];
}

/** First-instance court seats (city names as written after بـ). */
const FIRST_INSTANCE_SEATS = [
  "الرباط", "تمارة", "سلا", "الخميسات", "تيفلت", "الرماني",
  "القنيطرة", "سيدي قاسم", "مشرع بلقصيري", "سيدي سليمان", "سوق أربعاء الغرب",
  /* Casablanca has no single first-instance court: it has the civil,
     social and penal three, added below. */
  "المحمدية", "بنسليمان", "بوزنيقة",
  "الجديدة", "سيدي بنور",
  "فاس", "تاونات", "صفرو", "بولمان",
  "تازة", "جرسيف",
  "مراكش", "تحناوت", "شيشاوة", "إمنتانوت", "قلعة السراغنة", "ابن جرير",
  "ورزازات", "زاكورة", "تنغير",
  "آسفي", "اليوسفية", "الصويرة",
  "مكناس", "أزرو", "الحاجب",
  "الرشيدية", "أرفود", "ميدلت", "الريش",
  "أكادير", "إنزكان", "بيوكرى", "تارودانت", "أولاد تايمة", "تزنيت", "طاطا",
  "كلميم", "طانطان", "أسا الزاك", "سيدي إفني",
  "العيون", "بوجدور", "السمارة",
  "الداخلة",
  "طنجة", "أصيلة", "العرائش", "القصر الكبير",
  "تطوان", "المضيق", "شفشاون", "وزان",
  "سطات", "بن أحمد", "برشيد",
  "بني ملال", "قصبة تادلة", "الفقيه بن صالح", "سوق السبت أولاد النمة",
  "أزيلال", "دمنات", "خنيفرة",
  "خريبكة", "وادي زم", "أبي الجعد",
  "وجدة", "جرادة", "تاوريرت", "بركان", "فجيج",
  "الناضور", "الدريوش",
  "الحسيمة", "تارجيست",
];

const APPEAL_SEATS = [
  "الرباط", "القنيطرة", "طنجة", "تطوان", "الدار البيضاء", "سطات",
  "الجديدة", "خريبكة", "بني ملال", "فاس", "مكناس", "الرشيدية", "تازة",
  "الحسيمة", "الناضور", "وجدة", "مراكش", "آسفي", "ورزازات", "أكادير",
  "تارودانت", "كلميم", "العيون", "الداخلة",
];

/** Commercial and administrative first-instance courts sit in these cities. */
const SPECIALIZED_SEATS = [
  "الرباط", "الدار البيضاء", "فاس", "وجدة", "طنجة", "مراكش",
  "بني ملال", "أكادير", "العيون", "الداخلة",
];

const COMMERCIAL_APPEAL_SEATS = ["الدار البيضاء", "فاس", "طنجة", "مراكش", "أكادير"];
const ADMINISTRATIVE_APPEAL_SEATS = ["الرباط", "فاس", "طنجة", "مراكش", "أكادير"];

/* Each kind of court has its own place, in the order they are used:
   الابتدائية، الاستئنافية، التجارية، then الإدارية، قضاء الأسرة، النقض. */
export const COURT_GROUPS: CourtGroup[] = [
  {
    key: "first",
    label: "المحاكم الابتدائية",
    shortLabel: "الابتدائية",
    courts: [
      ...FIRST_INSTANCE_SEATS.map((city) => `المحكمة الابتدائية ${at(city)}`),
      "المحكمة الابتدائية المدنية بالدار البيضاء",
      "المحكمة الابتدائية الاجتماعية بالدار البيضاء",
      "المحكمة الابتدائية الزجرية بالدار البيضاء",
    ],
  },
  {
    key: "appeal",
    label: "المحاكم الاستئنافية",
    shortLabel: "الاستئنافية",
    courts: APPEAL_SEATS.map((city) => `محكمة الاستئناف ${at(city)}`),
  },
  {
    key: "commercial",
    label: "المحاكم التجارية",
    shortLabel: "التجارية",
    courts: [
      ...SPECIALIZED_SEATS.map((city) => `المحكمة الابتدائية التجارية ${at(city)}`),
      ...COMMERCIAL_APPEAL_SEATS.map((city) => `محكمة الاستئناف التجارية ${at(city)}`),
    ],
  },
  {
    key: "administrative",
    label: "المحاكم الإدارية",
    shortLabel: "الإدارية",
    courts: [
      ...SPECIALIZED_SEATS.map((city) => `المحكمة الابتدائية الإدارية ${at(city)}`),
      ...ADMINISTRATIVE_APPEAL_SEATS.map(
        (city) => `محكمة الاستئناف الإدارية ${at(city)}`,
      ),
    ],
  },
  {
    key: "family",
    label: "أقسام قضاء الأسرة",
    shortLabel: "قضاء الأسرة",
    courts: [
      ...FIRST_INSTANCE_SEATS.map(
        (city) => `قسم قضاء الأسرة بالمحكمة الابتدائية ${at(city)}`,
      ),
      "قسم قضاء الأسرة بالمحكمة الابتدائية المدنية بالدار البيضاء",
    ],
  },
  {
    key: "cassation",
    label: "محكمة النقض",
    shortLabel: "النقض",
    courts: ["محكمة النقض بالرباط"],
  },
];

/** Which place a court belongs to — exact list membership first, then the
    words in its name, so a hand-written court still lands in its place. */
export function courtKind(court: string): CourtKind | null {
  const name = court.trim();
  if (!name) return null;
  for (const group of COURT_GROUPS) {
    if (group.courts.includes(name)) return group.key;
  }
  if (name.includes("قضاء الأسرة")) return "family";
  if (name.includes("التجارية")) return "commercial";
  if (name.includes("الإدارية")) return "administrative";
  if (name.includes("النقض")) return "cassation";
  if (name.includes("الاستئناف")) return "appeal";
  if (name.includes("الابتدائية")) return "first";
  return null;
}

export const ALL_COURTS: string[] = COURT_GROUPS.flatMap((g) => g.courts);

/** Loose Arabic matching so «استئناف فاس» or «ابتدائية رباط» find the court. */
export function normalizeCourtSearch(text: string): string {
  return text
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function courtMatches(court: string, query: string): boolean {
  const hay = normalizeCourtSearch(court);
  return normalizeCourtSearch(query)
    .split(" ")
    .filter(Boolean)
    .every((token) => hay.includes(token.replace(/^ال/, "")) || hay.includes(token));
}
