export function stampOf(date: Date): string {
  return `${dateOf(date)} ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

export function dateOf(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  return `${year}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}
