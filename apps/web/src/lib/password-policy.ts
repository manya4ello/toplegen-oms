export const MIN_NEW_PASSWORD_CODE_POINTS = 15;
export const MAX_NEW_PASSWORD_UTF8_BYTES = 72;

export type NewPasswordPolicyError = 'empty' | 'too-short' | 'too-long';

export function getNewPasswordPolicyError(
  password: string,
): NewPasswordPolicyError | null {
  if (!password || password.trim().length === 0) return 'empty';
  if (Array.from(password).length < MIN_NEW_PASSWORD_CODE_POINTS) {
    return 'too-short';
  }
  if (new TextEncoder().encode(password).length > MAX_NEW_PASSWORD_UTF8_BYTES) {
    return 'too-long';
  }
  return null;
}

export function getNewPasswordPolicyMessage(
  locale: string,
  error?: NewPasswordPolicyError,
): string {
  const messages: Record<
    'en' | 'ru' | 'he',
    { hint: string; empty: string; 'too-short': string; 'too-long': string }
  > = {
    en: {
      hint: 'Use at least 15 characters. Passwords are limited to 72 UTF-8 bytes; spaces are allowed.',
      empty: 'Password cannot be empty or only spaces.',
      'too-short': 'Password must contain at least 15 characters.',
      'too-long': 'Password must not exceed 72 UTF-8 bytes.',
    },
    ru: {
      hint: 'Не менее 15 символов. Максимум — 72 байта UTF-8; пробелы допускаются.',
      empty: 'Пароль не может быть пустым или состоять только из пробелов.',
      'too-short': 'Пароль должен содержать не менее 15 символов.',
      'too-long': 'Пароль не должен превышать 72 байта UTF-8.',
    },
    he: {
      hint: 'יש להשתמש ב-15 תווים לפחות. הסיסמה מוגבלת ל-72 בתים ב-UTF-8; אפשר להשתמש ברווחים.',
      empty: 'הסיסמה לא יכולה להיות ריקה או להכיל רווחים בלבד.',
      'too-short': 'הסיסמה חייבת להכיל לפחות 15 תווים.',
      'too-long': 'הסיסמה לא יכולה לחרוג מ-72 בתים ב-UTF-8.',
    },
  };
  const localized = messages[locale as 'en' | 'ru' | 'he'] ?? messages.en;
  return error ? localized[error] : localized.hint;
}
