export function smsPhone(value?: string | null) {
  const compact = value?.replace(/[\s().-]/g, "") ?? "";
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  if (/^[2-9]\d{2}[2-9]\d{6}$/.test(compact)) return `+1${compact}`;
  if (/^1[2-9]\d{2}[2-9]\d{6}$/.test(compact)) return `+${compact}`;
  return undefined;
}
