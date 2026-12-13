const OWNER_PREFIX = /^(demo|eve|wa):/;
const PHONE_CHARS = /^[\d\s+\-().]+$/;

export function rawContact(owner: string): string {
  return owner.replace(OWNER_PREFIX, "");
}

export function formatContactDisplay(owner: string): {
  label: string;
  raw: string;
  isPhone: boolean;
} {
  const raw = rawContact(owner);
  const trimmed = raw.trim();
  if (!trimmed || !PHONE_CHARS.test(trimmed)) {
    return { label: raw, raw, isPhone: false };
  }

  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) {
    return { label: raw, raw, isPhone: false };
  }

  const hasPlus = trimmed.startsWith("+");
  let localIndian: string | undefined;

  // Strip India country code (+91 / 91) or trunk 0 when it precedes a 10-digit number
  if (digits.length === 12 && digits.startsWith("91")) {
    localIndian = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("0") && !hasPlus) {
    localIndian = digits.slice(1);
  } else if (digits.length === 10) {
    localIndian = digits;
  }

  if (localIndian) {
    return {
      label: `${localIndian.slice(0, 5)} ${localIndian.slice(5)}`,
      raw,
      isPhone: true,
    };
  }

  // Keep non-Indian international numbers clearly marked
  if (digits.length >= 11) {
    return { label: `+${digits}`, raw, isPhone: true };
  }

  return { label: digits, raw, isPhone: true };
}
