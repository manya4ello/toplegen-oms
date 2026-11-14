import { buildAiConnectionHandoff } from './ai-connection-handoff';

describe('AI connection handoff prompt', () => {
  it.each(['ru', 'en', 'he'] as const)(
    'builds a safe, installation-specific %s handoff',
    (locale) => {
      const prompt = buildAiConnectionHandoff(
        locale,
        'https://customer.example/mcp',
      );

      expect(prompt).toContain('https://customer.example/mcp');
      expect(prompt).toMatch(/OAuth/);
      expect(prompt).toMatch(/401/);
      expect(prompt).toMatch(/password|пароль|סיסמה/);
      expect(prompt).toMatch(/read-only|только на чтение|קריאה בטוחה/);
    },
  );
});
