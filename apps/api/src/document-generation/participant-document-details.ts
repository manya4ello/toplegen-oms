import type { TransactionParticipants } from '../common/transaction-participants';
import type { DocumentLanguage } from './document-generation.types';
const labels = {
  en: ['Quote recipient', 'Buyer / payer', 'Ship to', 'Dealer / source', 'End customer', 'Pricing terms party'],
  ru: ['Получатель КП', 'Покупатель / плательщик', 'Грузополучатель', 'Дилер / источник', 'Конечный клиент', 'Сторона ценовых условий'],
  he: ['נמען ההצעה', 'קונה / משלם', 'נמען המשלוח', 'מפיץ / מקור', 'לקוח קצה', 'צד תנאי המחיר'],
} as const;
export function participantDocumentDetails(participants: TransactionParticipants | null | undefined, language: DocumentLanguage): Array<{ label: string; value: string }> {
  if (!participants) return [];
  const names = labels[language];
  return (['quoteRecipient', 'buyerPayer', 'shipTo', 'dealer', 'endCustomer', 'pricingParty'] as const).map((role, index) => ({ label: names[index]!, value: participants[role].name }));
}
