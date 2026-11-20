/** Project amounts use integer fen on the wire, and decimal yuan in the UI. */
export function parseYuan(value: string): number | null {
  const text = value.normalize("NFKC").trim();
  if (!text) return null;
  if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) {
    throw new Error("请输入非负金额，最多保留两位小数");
  }
  const [whole, fraction = ""] = text.replace(/,/g, "").split(".");
  const digits = whole.replace(/^0+/, "");
  if (digits.length > 12) throw new Error("项目金额最高为 999,999,999,999.99 元");
  return Number(digits + fraction.padEnd(2, "0"));
}

const wholeYuan = new Intl.NumberFormat("zh-CN");

export function formatYuan(fen: number | bigint): string {
  const cents = BigInt(fen);
  return wholeYuan.format(cents / 100n) + "." + (cents % 100n).toString().padStart(2, "0");
}
