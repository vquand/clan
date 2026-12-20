import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function foldText(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd');
}

// Accent-insensitive subsequence match: "dv" finds "Đỗ Văn".
export function fuzzyMatch(text: string, query: string) {
  const needle = foldText(query).replace(/\s+/g, '');
  const haystack = foldText(text);
  let found = 0;
  for (const char of haystack) {
    if (char === needle[found]) found += 1;
    if (found === needle.length) return true;
  }
  return needle.length === 0;
}
