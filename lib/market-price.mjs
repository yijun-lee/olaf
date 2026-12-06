import { FIXTURE_SPEC } from "./ledger.mjs";

const DAY = 24 * 60 * 60 * 1000;
const FRESH_DAYS = 5;
const DATE_FORMAT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });
const API_ENDPOINT = "https://www.kamis.or.kr/service/price/xml.do";
const ARCHIVE_URL = "https://www.kamis.or.kr/customer/archive/archive.do?action=detail&archiveNo=239";
const API_DOCS = "https://www.kamis.or.kr/customer/reference/openapi_list.do?action=detail&boardno=16";

// KAMIS codebook: productno 936 is wholesale (02), category 600, item 611,
// kind 04 and grade 05. Its wholesale research unit is exactly 20 kg.
const SERIES = Object.freeze({
  item: "냉동 고등어",
  origin: "수입산",
  grade: "중품",
  unitKg: 20,
  currency: "KRW",
  market: "중도매인 판매가격",
  code: "02/600/611/04/05",
});
const ARCHIVED_MONTH = Object.freeze({ amountKrw: 183267, asOf: "2026-11-30", periodLabel: "2026년 11월 월평균" });
const IMPORTED_ORIGIN = /^(?:노르웨이|norway|norwegian|수입|imported|러시아|아이슬란드|영국|중국|일본)(?:산)?$/i;
const MATCH_NOTE = "같은 상품군·20kg 조사 단위의 참고 시세입니다. 국가별 원산지나 마리당 중량은 이 시리즈에서 구분하지 않으며 대출 단가에는 자동 반영하지 않습니다.";

function koreaDate(time) {
  const parts = Object.fromEntries(DATE_FORMAT.formatToParts(time).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function compact(text) {
  return String(text ?? "").normalize("NFKC").replace(/\s/g, "");
}

function supportedSpec(spec) {
  const name = compact(spec?.name);
  const origin = compact(spec?.origin);
  return /^(?:냉동(?:통)?고등어|(?:통)?고등어냉동)$/.test(name)
    && IMPORTED_ORIGIN.test(origin)
    && Number(spec?.boxKg) === SERIES.unitKg;
}

function parseDay(row) {
  const raw = String(row?.regday ?? "").trim();
  const full = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  const short = raw.match(/^(\d{1,2})[-/.](\d{1,2})$/);
  const parts = full?.slice(1) ?? (short && /^\d{4}$/.test(String(row.yyyy)) ? [String(row.yyyy), ...short.slice(1)] : null);
  if (!parts) return null;
  const [year, month, day] = parts;
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

function parseKrw(value) {
  const text = String(value ?? "").trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return null;
  const amount = Number(text.replaceAll(",", ""));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

function observations(data, today) {
  const rows = Array.isArray(data?.data) ? data.data : data?.data?.item;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const kind = compact(row?.kindname);
    const day = parseDay(row);
    const price = parseKrw(row?.price);
    const grade = compact(row?.productrankname ?? row?.graderankname ?? row?.grade);
    const code = String(row?.productrankcode ?? row?.product_rank_code ?? "");
    const unit = compact(row?.unit);
    if (!day || day > today || price === null || compact(row?.itemname) !== "고등어"
        || !/^(?:냉동\(수입(?:산)?\)|수입(?:산)?\(냉동\))(?:\/중품)?$/.test(kind)
        || (unit && !/^20(?:kg|킬로그램)$/.test(unit.toLowerCase()))
        || (grade && grade !== "중품") || (code && code !== "05")) return [];
    const location = [row.countyname, row.marketname].filter(Boolean).join(" ").trim();
    return [{ day, price, location }];
  });
}

function summarizeMostRecent(rows) {
  if (!rows.length) return null;
  const asOf = rows.map((row) => row.day).sort().at(-1);
  const sameDay = rows.filter((row) => row.day === asOf);
  const aggregate = sameDay.find((row) => /^(?:전체|전국|평균|조사평균|전체평균|전국평균)$/.test(compact(row.location)));
  if (aggregate) {
    return { amountKrw: aggregate.price, asOf, periodLabel: asOf, statistic: "KAMIS 공표 평균", observations: sameDay.length };
  }
  const prices = sameDay.map((row) => row.price).sort((first, second) => first - second);
  const midpoint = Math.floor(prices.length / 2);
  const amountKrw = prices.length % 2 === 1 ? prices[midpoint] : Math.round((prices[midpoint - 1] + prices[midpoint]) / 2);
  return { amountKrw, asOf, periodLabel: asOf, statistic: "KAMIS 조회 표본 중앙값", observations: prices.length };
}

function archivedReference(today, reason) {
  if (today < ARCHIVED_MONTH.asOf) {
    return {
      ...SERIES,
      status: "unavailable",
      mode: "none",
      match: "none",
      source: "aT KAMIS",
      sourceUrl: API_DOCS,
      amountKrw: null,
      asOf: null,
      fetchedAt: null,
      reason,
      note: "이 조회일 이전에 저장돼 있던 시세가 없습니다.",
    };
  }
  return {
    ...SERIES,
    ...ARCHIVED_MONTH,
    status: "stale",
    mode: "snapshot",
    match: "reference",
    period: "month",
    statistic: "KAMIS 공표 월평균",
    source: "aT KAMIS 공개 아카이브",
    sourceUrl: ARCHIVE_URL,
    fetchedAt: null,
    reason,
    ageDays: ageDays(ARCHIVED_MONTH.asOf, today),
    note: `저장된 월평균입니다. 실시간 조회값이 아닙니다. ${MATCH_NOTE}`,
  };
}

function ageDays(date, today) {
  return (Date.parse(today) - Date.parse(date)) / DAY;
}

function apiUrl(today, since, key, id) {
  const url = new URL(API_ENDPOINT);
  url.search = new URLSearchParams({
    action: "periodWholesaleProductList",
    p_startday: since,
    p_endday: today,
    p_itemcategorycode: "600",
    p_itemcode: "611",
    p_kindcode: "04",
    p_productrankcode: "05",
    p_convert_kg_yn: "N",
    p_cert_key: key,
    p_cert_id: id,
    p_returntype: "json",
  }).toString();
  return url;
}

/** Price reference only. This function neither sets a collateral value nor touches any wallet. */
export async function getMarketPrice({
  spec = FIXTURE_SPEC,
  now = Date.now(),
  apiKey = process.env.KAMIS_API_KEY,
  apiId = process.env.KAMIS_API_ID,
  fetchImpl = globalThis.fetch,
} = {}) {
  const today = koreaDate(now);
  if (!supportedSpec(spec)) {
    return {
      ...SERIES,
      status: "unavailable",
      mode: "none",
      match: "none",
      source: "aT KAMIS",
      sourceUrl: API_DOCS,
      amountKrw: null,
      asOf: null,
      fetchedAt: null,
      reason: "unsupported-spec",
      note: "현재 참고 시리즈는 수입 냉동 통고등어 20kg만 지원해요. 이 입고 규격에는 시세를 적용하지 않습니다.",
    };
  }
  if (!apiKey?.trim() || !apiId?.trim()) return archivedReference(today, "credentials-required");

  try {
    const response = await fetchImpl(apiUrl(today, koreaDate(now - 14 * DAY), apiKey.trim(), apiId.trim()), {
      headers: { accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return archivedReference(today, "provider-unavailable");
    const body = await response.json();
    const code = String(body?.data?.error_code ?? body?.error_code ?? "000");
    if (code === "900") return archivedReference(today, "authentication-failed");
    if (!["000", "0"].includes(code)) {
      return archivedReference(today, code === "001" ? "no-observations" : "provider-unavailable");
    }
    const latest = summarizeMostRecent(observations(body, today));
    if (!latest) return archivedReference(today, "no-observations");
    const age = ageDays(latest.asOf, today);
    return {
      ...SERIES,
      ...latest,
      status: age <= FRESH_DAYS ? "fresh" : "stale",
      mode: "api",
      match: "reference",
      period: "day",
      source: "aT KAMIS 일별 도매 API",
      sourceUrl: API_DOCS,
      fetchedAt: new Date(now).toISOString(),
      reason: age <= FRESH_DAYS ? null : "old-observation",
      ageDays: age,
      note: age <= FRESH_DAYS ? MATCH_NOTE : `최근 조회된 관측일이 오래됐어요. ${MATCH_NOTE}`,
    };
  } catch {
    return archivedReference(today, "provider-unavailable");
  }
}
